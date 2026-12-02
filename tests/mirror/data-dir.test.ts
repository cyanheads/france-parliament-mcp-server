/**
 * @fileoverview FRPARL_DATA_DIR resolution shared by the mirror CLI, server and bundle.
 * @module tests/mirror/data-dir
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mirrorDataDir } from '../../src/services/mirror/catalog.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('mirrorDataDir', () => {
  it.each([
    [undefined, join(homedir(), '.local', 'share', 'france-parliament-mcp-server')],
    ['  ', join(homedir(), '.local', 'share', 'france-parliament-mcp-server')],
    ['/srv/frparl/', '/srv/frparl'],
    ['~', homedir()],
    ['~/frparl', join(homedir(), 'frparl')],
  ])('resolves %j to %s', (value, expected) => {
    vi.stubEnv('FRPARL_DATA_DIR', value);
    expect(mirrorDataDir()).toBe(expected);
  });

  // An unsubstituted bundle placeholder must fail like any other relative path.
  it.each(['mirror', './mirror', '~frparl/mirror', `\${user_config.data_dir}`])(
    'rejects the relative path %j instead of resolving it against the working directory',
    (value) => {
      vi.stubEnv('FRPARL_DATA_DIR', value);
      let thrown: unknown;
      try {
        mirrorDataDir();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(McpError);
      expect((thrown as McpError).code).toBe(JsonRpcErrorCode.ConfigurationError);
      expect((thrown as McpError).message).toContain(value);
    },
  );
});
