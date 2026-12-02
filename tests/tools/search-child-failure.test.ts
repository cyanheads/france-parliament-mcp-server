/**
 * @fileoverview An unexpected search-child failure keeps its underlying error as the cause.
 * @module tests/tools/search-child-failure
 */
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { dispatchSearch } from '../../src/services/parliament/search-dispatch.js';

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

it('rejects with the child error as the cause when the search fails outside the tool contract', async () => {
  const search = dispatchSearch(
    { family: 'members', input: { offset: 0, limit: 25 } },
    new AbortController().signal,
  );
  await setImmediate();
  const child = children[0];
  child?.emit('message', {
    kind: 'failed',
    name: 'SqliteError',
    message: 'file is not a database',
    stack: 'SqliteError: file is not a database\n    at readSearch',
  });
  child?.emit('close');
  const error = await search.catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe('Parliamentary search worker failed.');
  expect((error as Error).cause).toMatchObject({
    name: 'SqliteError',
    message: 'file is not a database',
    stack: 'SqliteError: file is not a database\n    at readSearch',
  });
});
