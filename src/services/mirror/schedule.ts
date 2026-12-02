/**
 * @fileoverview Background mirror jobs for HTTP servers.
 * @module services/mirror/schedule
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { schedulerService } from '@cyanheads/mcp-ts-core/utils';
import type { MirrorCommand } from './lifecycle.js';

/** Schedule hourly publication top-up and daily bulk refresh outside the serving process. */
export async function startMirrorSchedule(
  entryPath: string,
  onError: (error: unknown) => void,
): Promise<() => Promise<void>> {
  let running: { child: ChildProcess; done: Promise<void> } | undefined;
  let stopped = false;
  async function run(command: MirrorCommand): Promise<void> {
    if (stopped || running) return;
    const child = spawn(process.execPath, [...process.execArgv, entryPath, command], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const done = new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        if (code === 0 || stopped) resolve();
        else reject(new Error(`${command} child ended with ${signal ?? code}`));
      });
    });
    running = { child, done };
    try {
      await done;
    } catch (error) {
      if (!stopped) onError(error);
    } finally {
      running = undefined;
    }
  }

  const jobs = [
    {
      id: 'frparl-bulk-refresh',
      cron: '20 4 * * *',
      command: 'mirror:refresh',
      description: 'Refresh official Parliament archives',
    },
    {
      id: 'frparl-publication-top-up',
      cron: '0 * * * *',
      command: 'mirror:top-up',
      description: 'Import standalone Assemblée publications',
    },
  ] as const;
  const registered: string[] = [];
  try {
    for (const job of jobs) {
      await schedulerService.schedule(job.id, job.cron, () => run(job.command), job.description);
      registered.push(job.id);
      schedulerService.start(job.id);
    }
  } catch (error) {
    for (const id of registered) schedulerService.remove(id);
    throw error;
  }

  return async () => {
    stopped = true;
    for (const id of registered.splice(0)) schedulerService.remove(id);
    const job = running;
    if (!job) return;
    job.child.kill('SIGTERM');
    const force = setTimeout(() => job.child.kill('SIGKILL'), 4000);
    try {
      await job.done;
    } finally {
      clearTimeout(force);
    }
  };
}
