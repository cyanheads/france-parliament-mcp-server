/**
 * @fileoverview Run one read-only parliamentary search in a disposable child process.
 * @module services/parliament/search-child
 */
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { readSearch, type SearchRequest } from './search-dispatch.js';

/** The reply preserves tool-level errors without extending the child privilege boundary. */
export type SearchReply =
  | { kind: 'result'; value: Awaited<ReturnType<typeof readSearch>> }
  | { kind: 'domain-error'; code: McpError['code']; message: string; data: McpError['data'] }
  | { kind: 'failed' };

process.once('message', async (request: SearchRequest) => {
  let reply: SearchReply;
  try {
    reply = { kind: 'result', value: await readSearch(request) };
  } catch (error) {
    reply =
      error instanceof McpError
        ? { kind: 'domain-error', code: error.code, message: error.message, data: error.data }
        : { kind: 'failed' };
  }
  process.send?.(reply, () => process.disconnect?.());
});
