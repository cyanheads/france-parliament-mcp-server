/**
 * @fileoverview Verify the published caller guide through the STDIO entry point.
 * @module tests/integration/skills
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('serves the packaged guide from outside the application root', async () => {
  const server = spawn(
    'bun',
    ['run', fileURLToPath(new URL('../../src/index.ts', import.meta.url))],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, MCP_TRANSPORT_TYPE: 'stdio' },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  const uri = 'skill://france-parliament-guide/SKILL.md';
  const request = async (id: number, method: string, params?: Record<string, unknown>) => {
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    const reply = await lines.next();
    if (reply.done || typeof reply.value !== 'string')
      throw new Error(`Server closed before responding to ${method}`);
    const message: unknown = JSON.parse(reply.value);
    expect(message).toMatchObject({ id });
    return message;
  };
  try {
    const initialize = await request(1, 'initialize', {
      protocolVersion: '2025-11-25',
      clientInfo: { name: 'frparl-test', version: '1.0.0' },
      capabilities: {},
    });
    expect(initialize).toMatchObject({
      id: 1,
      result: {
        serverInfo: { name: 'france-parliament-mcp-server' },
        capabilities: { tools: {}, extensions: { 'io.modelcontextprotocol/skills': {} } },
      },
    });
    server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

    expect(await request(2, 'resources/list')).toMatchObject({
      result: { resources: [{ uri }] },
    });
    const text = await readFile(
      new URL('../../skills/france-parliament-guide/SKILL.md', import.meta.url),
      'utf8',
    );
    expect(await request(3, 'resources/read', { uri })).toMatchObject({
      result: { contents: [{ uri, text }] },
    });
    expect(
      await request(4, 'resources/read', { uri: 'skill://france-parliament-guide/missing.md' }),
    ).toMatchObject({ error: { code: -32602 } });
  } finally {
    server.kill();
    await lines.return?.();
  }
});
