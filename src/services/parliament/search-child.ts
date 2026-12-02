/**
 * @fileoverview Run one read-only parliamentary search in a disposable child process.
 * @module services/parliament/search-child
 */
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { readSearch, type SearchRequest } from './search-dispatch.js';

/**
 * The reply preserves tool-level errors without extending the child privilege boundary. Any other
 * failure carries its description back as data, so the parent can log it as the error's cause.
 */
export type SearchReply =
  | { kind: 'result'; value: Awaited<ReturnType<typeof readSearch>> }
  | { kind: 'domain-error'; code: McpError['code']; message: string; data: McpError['data'] }
  | { kind: 'failed'; name: string; message: string; stack: string | undefined };

process.once('message', async (request: SearchRequest) => {
  let reply: SearchReply;
  try {
    reply = { kind: 'result', value: await readSearch(request) };
  } catch (error) {
    if (error instanceof McpError) {
      reply = { kind: 'domain-error', code: error.code, message: error.message, data: error.data };
    } else {
      const { name, message, stack } = error instanceof Error ? error : new Error(String(error));
      reply = { kind: 'failed', name, message, stack };
    }
  }
  process.send?.(reply, () => process.disconnect?.());
});
