/**
 * @fileoverview Shared HTTP search scheduling and cancellation at the child-process boundary.
 * @module tests/tools/http-search
 */
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it, vi } from 'vitest';
import { searchAmendmentsTool } from '../../src/mcp-server/tools/definitions/search-amendments.tool.js';
import { searchDossiersTool } from '../../src/mcp-server/tools/definitions/search-dossiers.tool.js';
import { searchMembersTool } from '../../src/mcp-server/tools/definitions/search-members.tool.js';
import { searchVotesTool } from '../../src/mcp-server/tools/definitions/search-votes.tool.js';
import { stopSearchChildren } from '../../src/services/parliament/search-dispatch.js';

class SearchChild extends EventEmitter {
  send = vi.fn();
  kill = vi.fn();
}

const children: SearchChild[] = [];
vi.mock('@cyanheads/mcp-ts-core/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core/config')>()),
  config: { mcpTransportType: 'http' },
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  fork: () => {
    const child = new SearchChild();
    children.push(child);
    return child;
  },
}));

it('admits searches across families, yields while waiting, and cancels work on disconnect or shutdown', async () => {
  const active = new AbortController();
  const queued = new AbortController();
  const pending = [
    runToolContract(searchMembersTool, {}, { context: { signal: active.signal } }),
    runToolContract(searchDossiersTool, {}, { context: { signal: queued.signal } }),
    runToolContract(searchVotesTool, {}),
    runToolContract(searchAmendmentsTool, {}),
    runToolContract(searchMembersTool, {}),
  ];
  await setImmediate();
  expect(children).toHaveLength(1);
  const overflow = await runToolContract(searchVotesTool, {});
  expect(overflow.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.ServiceUnavailable, data: { retryable: true } },
  });
  expect(overflow.content[0]).toMatchObject({ text: expect.stringContaining('Retry this search') });
  const first = children[0];
  expect(first?.send).toHaveBeenCalledWith(
    { family: 'members', input: { offset: 0, limit: 25 } },
    expect.any(Function),
  );

  queued.abort();
  const cancelled = await pending[1];
  expect(cancelled?.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
  expect(cancelled?.content[0]).toMatchObject({ text: expect.stringContaining('aborted') });
  active.abort();
  expect(first?.kill).toHaveBeenCalledWith('SIGKILL');
  expect(children).toHaveLength(1);
  first?.emit('close');
  expect((await pending[0])?.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });

  expect(children).toHaveLength(2);
  const second = children[1];
  expect(second?.send).toHaveBeenCalledWith(
    { family: 'votes', input: { offset: 0, limit: 25 } },
    expect.any(Function),
  );
  const stopped = stopSearchChildren();
  expect(second?.kill).toHaveBeenCalledWith('SIGKILL');
  second?.emit('close');
  await stopped;
  for (const result of await Promise.all(pending.slice(2))) {
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ServiceUnavailable, data: { retryable: true } },
    });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('shutting down') });
  }
  expect(children).toHaveLength(2);
});
