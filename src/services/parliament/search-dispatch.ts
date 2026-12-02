/**
 * @fileoverview Bound HTTP search work outside the transport event loop.
 * @module services/parliament/search-dispatch
 */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from '@cyanheads/mcp-ts-core/config';
import { type ErrorContract, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { mirrorDataDir } from '../mirror/catalog.js';
import { searchAmendments } from './amendment-queries.js';
import { searchDossiers } from './dossier-queries.js';
import { searchMembers } from './member-queries.js';
import type { SearchReply } from './search-child.js';
import { searchVotes } from './vote-queries.js';

const searches = {
  amendments: searchAmendments,
  dossiers: searchDossiers,
  members: searchMembers,
  votes: searchVotes,
};
type SearchFamily = keyof typeof searches;
type SearchResult<T extends SearchFamily> = Awaited<ReturnType<(typeof searches)[T]>>;

/** Map each query family to its validated selectors. */
export type SearchRequest = {
  [Family in SearchFamily]: { family: Family; input: Parameters<(typeof searches)[Family]>[0] };
}[SearchFamily];

/** Execute the SQLite query chosen by the validated request. */
export function readSearch(request: SearchRequest) {
  switch (request.family) {
    case 'amendments':
      return searches.amendments(request.input);
    case 'dossiers':
      return searches.dossiers(request.input);
    case 'members':
      return searches.members(request.input);
    case 'votes':
      return searches.votes(request.input);
  }
}

// One CPU-intensive search per serving process, with room for a short burst.
const maxPending = 4;
const pending = new Set<() => void>();
const shutdown = new AbortController();
let running: Promise<void> | undefined;

/** One retry contract for HTTP admission and shutdown across the four searches. */
export const searchUnavailableError = {
  code: JsonRpcErrorCode.ServiceUnavailable,
  reason: 'search_unavailable',
  when: 'The HTTP server is at search capacity or is shutting down.',
  recovery: 'Wait briefly, then retry the same search.',
  retryable: true,
  thrownBy: 'service',
} as const satisfies ErrorContract;

function searchUnavailable(message: string): McpError {
  const { code, reason, retryable } = searchUnavailableError;
  return new McpError(code, message, { reason, retryable });
}

/** Cancel queued and running searches and wait until the corresponding SQLite readers exit. */
export async function stopSearchChildren(): Promise<void> {
  shutdown.abort(searchUnavailable('The parliamentary server is shutting down.'));
  await running;
}

/** Run a validated search directly in STDIO and through the shared admission queue in HTTP. */
export async function dispatchSearch<T extends SearchRequest>(
  request: T,
  signal: AbortSignal,
): Promise<SearchResult<T['family']>> {
  signal.throwIfAborted();
  if (config.mcpTransportType !== 'http') {
    const result = await readSearch(request);
    signal.throwIfAborted();
    return result as SearchResult<T['family']>;
  }

  const cancellation = AbortSignal.any([signal, shutdown.signal]);
  cancellation.throwIfAborted();
  if (pending.size >= maxPending)
    throw searchUnavailable('The parliamentary search queue is full.');

  return new Promise<SearchResult<T['family']>>((resolve, reject) => {
    const cancelPending = () => {
      pending.delete(start);
      reject(cancellation.reason);
    };
    const start = () => {
      cancellation.removeEventListener('abort', cancelPending);
      running = runChild(request, cancellation)
        .then(
          // The child runs readSearch for this same family, then returns its page.
          (value) => resolve(value as SearchResult<T['family']>),
          reject,
        )
        .finally(() => {
          running = undefined;
          const next = pending.values().next().value;
          if (next) {
            pending.delete(next);
            next();
          }
        });
    };
    if (!running) start();
    else {
      pending.add(start);
      cancellation.addEventListener('abort', cancelPending, { once: true });
    }
  });
}

async function runChild(request: SearchRequest, signal: AbortSignal) {
  const childPath = import.meta.url.endsWith('.ts') ? './search-child.ts' : './search-child.js';
  const child = fork(fileURLToPath(new URL(childPath, import.meta.url)), [], {
    env: { FRPARL_DATA_DIR: mirrorDataDir() },
    execArgv: process.versions.bun ? ['--no-env-file'] : [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let reply: SearchReply | undefined;
  let failure: Error | undefined;
  const terminate = () => child.kill('SIGKILL');
  signal.addEventListener('abort', terminate, { once: true });
  try {
    await new Promise<void>((resolve) => {
      child.once('message', (message: SearchReply) => {
        reply = message;
      });
      child.on('error', (error) => {
        failure = error;
        terminate();
      });
      child.once('close', resolve);
      child.send(request, (error) => {
        if (error) {
          failure = error;
          terminate();
        }
      });
    });
    signal.throwIfAborted();
    if (reply?.kind === 'result') return reply.value;
    if (reply?.kind === 'domain-error') throw new McpError(reply.code, reply.message, reply.data);
    if (reply?.kind === 'failed') {
      // The cause reaches the server log only; the client sees the generic failure.
      failure = Object.assign(new Error(reply.message), { name: reply.name });
      if (reply.stack) failure.stack = reply.stack;
    }
    throw new Error('Parliamentary search worker failed.', { cause: failure });
  } finally {
    signal.removeEventListener('abort', terminate);
  }
}
