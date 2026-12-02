/**
 * @fileoverview Stages and verifies the portable Node STDIO MCPB.
 * @module scripts/bundle
 */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import rootPackage from '../package.json' with { type: 'json' };

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const bundleName = `${rootPackage.name.split('/').at(-1)}.mcpb`;
const scanner = 'node_modules/@socketsecurity/bun-security-scanner';
const cache = join(root, '.cache');
mkdirSync(cache, { recursive: true });
const staging = mkdtempSync(join(cache, 'mcpb-'));
const payload = join(staging, 'payload');
const bundle = join(staging, bundleName);

try {
  for (const file of ['package.json', 'bun.lock', 'bunfig.toml', scanner]) {
    cpSync(join(root, file), join(payload, file), { recursive: true });
  }
  // The scanner is a dev dependency, so seed it as the Docker production stage does.
  execFileSync(
    process.execPath,
    ['install', '--production', '--omit=peer', '--frozen-lockfile', '--ignore-scripts'],
    { cwd: payload, stdio: 'inherit' },
  );
  rmSync(join(payload, scanner), { recursive: true });

  // The bundle reads the mirror with node:sqlite. Keep the writer's dependencies
  // available to the cleaner until it has walked the Desktop runtime graph.
  const dependencies: Record<string, string> = { ...rootPackage.dependencies };
  delete dependencies['better-sqlite3'];
  const runtimePackage: Partial<typeof rootPackage> = { ...rootPackage };
  delete runtimePackage.devDependencies;
  writeFileSync(
    join(payload, 'package.json'),
    JSON.stringify({ ...runtimePackage, dependencies }, null, 2),
  );
  for (const file of ['manifest.json', '.mcpbignore', 'README.md', 'LICENSE', 'server.json']) {
    cpSync(join(root, file), join(payload, file));
  }
  const skills = join(root, 'skills');
  if (existsSync(skills)) cpSync(skills, join(payload, 'skills'), { recursive: true });
  cpSync(dist, join(payload, 'dist'), {
    recursive: true,
    filter: (source) => !source.endsWith('.mcpb'),
  });

  execFileSync('npx', ['-y', '@anthropic-ai/mcpb', 'pack', payload, bundle], { stdio: 'inherit' });
  execFileSync(process.execPath, ['run', join(root, 'scripts/clean-mcpb.ts'), bundle], {
    stdio: 'inherit',
  });

  const entries = execFileSync('unzip', ['-Z1', bundle], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }).split('\n');
  const forbidden = entries.filter((entry) =>
    /\.(?:node|mcpb|dll|dylib|so)$|(?:^|\/)node_modules\/better-sqlite3\//.test(entry),
  );
  if (forbidden.length > 0) {
    throw new Error(`Non-portable content in Desktop bundle:\n${forbidden.join('\n')}`);
  }

  renameSync(bundle, join(dist, bundleName));
} finally {
  rmSync(staging, { recursive: true, force: true });
}
