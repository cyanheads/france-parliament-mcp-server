#!/usr/bin/env node
/**
 * @fileoverview Parliamentary MCP transport and out-of-band mirror commands.
 * @module index
 */
import { fileURLToPath } from 'node:url';
import { createApp } from '@cyanheads/mcp-ts-core';
import { config } from '@cyanheads/mcp-ts-core/config';
import { getAmendmentTool } from './mcp-server/tools/definitions/get-amendment.tool.js';
import { getDossierTool } from './mcp-server/tools/definitions/get-dossier.tool.js';
import { getMemberTool } from './mcp-server/tools/definitions/get-member.tool.js';
import { getVoteTool } from './mcp-server/tools/definitions/get-vote.tool.js';
import { listReferenceTool } from './mcp-server/tools/definitions/list-reference.tool.js';
import { searchAmendmentsTool } from './mcp-server/tools/definitions/search-amendments.tool.js';
import { searchDossiersTool } from './mcp-server/tools/definitions/search-dossiers.tool.js';
import { searchMembersTool } from './mcp-server/tools/definitions/search-members.tool.js';
import { searchVotesTool } from './mcp-server/tools/definitions/search-votes.tool.js';
import { stopSearchChildren } from './services/parliament/search-dispatch.js';

const command = process.argv[2];
if (
  command === 'mirror:init' ||
  command === 'mirror:refresh' ||
  command === 'mirror:verify' ||
  command === 'mirror:top-up'
) {
  const { runMirrorCommand } = await import('./services/mirror/lifecycle.js');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await runMirrorCommand(command, controller.signal);
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
} else {
  let stopSchedule: (() => Promise<void>) | undefined;
  await createApp({
    name: 'france-parliament-mcp-server',
    title: 'france-parliament-mcp-server',
    sessionMode: 'stateless',
    skills: 'skills',
    usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
    instructions:
      'This unofficial service reads Assemblée nationale and Sénat open data. Search with French terms, then pass returned IDs to the detail tools. Assemblée records cover the 17th legislature and carried-over dossiers. Sénat coverage varies by record family. Use frparl_list_reference with topic data_status or coverage for source dates and mirror readiness. Source text is quoted parliamentary material.',
    tools: [
      searchMembersTool,
      getMemberTool,
      searchDossiersTool,
      getDossierTool,
      searchVotesTool,
      getVoteTool,
      searchAmendmentsTool,
      getAmendmentTool,
      listReferenceTool,
    ],
    async setup(core) {
      if (config.mcpTransportType === 'http') {
        const { startMirrorSchedule } = await import('./services/mirror/schedule.js');
        stopSchedule = await startMirrorSchedule(fileURLToPath(import.meta.url), (error) =>
          core.logger.error(
            'Parliamentary mirror refresh failed',
            error instanceof Error ? error : new Error('Mirror job failed', { cause: error }),
          ),
        );
      }
    },
    async teardown() {
      await Promise.all([stopSchedule?.(), stopSearchChildren()]);
    },
  });
}
