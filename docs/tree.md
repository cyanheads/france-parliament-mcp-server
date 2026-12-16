# france-parliament-mcp-server - Directory Structure

Generated on: 2026-12-16 10:41:46

```text
france-parliament-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── bundle.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── france-parliament-guide/
│       └── SKILL.md
├── src/
│   ├── mcp-server/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── get-amendment.tool.ts
│   │       │   ├── get-dossier.tool.ts
│   │       │   ├── get-member.tool.ts
│   │       │   ├── get-vote.tool.ts
│   │       │   ├── list-reference.tool.ts
│   │       │   ├── search-amendments.tool.ts
│   │       │   ├── search-dossiers.tool.ts
│   │       │   ├── search-members.tool.ts
│   │       │   └── search-votes.tool.ts
│   │       └── parliament-tool.ts
│   ├── services/
│   │   ├── assemblee/
│   │   │   ├── assemblee-json.ts
│   │   │   ├── normalize-assemblee-amendment.ts
│   │   │   ├── normalize-assemblee-dossier.ts
│   │   │   ├── normalize-assemblee-member.ts
│   │   │   ├── normalize-assemblee-vote.ts
│   │   │   └── read-assemblee.ts
│   │   ├── mirror/
│   │   │   ├── catalog.ts
│   │   │   ├── generation.ts
│   │   │   ├── lifecycle.ts
│   │   │   ├── publication-feed.ts
│   │   │   ├── schedule.ts
│   │   │   ├── source-files.ts
│   │   │   └── writer-catalog.ts
│   │   ├── parliament/
│   │   │   ├── amendment-facets.ts
│   │   │   ├── amendment-fates.ts
│   │   │   ├── amendment-number.ts
│   │   │   ├── amendment-queries.ts
│   │   │   ├── amendment-supersession.ts
│   │   │   ├── amendment-text.ts
│   │   │   ├── archives.ts
│   │   │   ├── assemblee-amendment-lookup.ts
│   │   │   ├── dossier-activity.ts
│   │   │   ├── dossier-queries.ts
│   │   │   ├── identifiers.ts
│   │   │   ├── member-queries.ts
│   │   │   ├── queries.ts
│   │   │   ├── reference.ts
│   │   │   ├── schema.ts
│   │   │   ├── search-child.ts
│   │   │   ├── search-dispatch.ts
│   │   │   ├── senate-constituency-code.ts
│   │   │   ├── source-contract.ts
│   │   │   ├── source-text.ts
│   │   │   ├── text.ts
│   │   │   └── vote-queries.ts
│   │   └── senat/
│   │       ├── amendment-groups.ts
│   │       ├── copy-import.ts
│   │       ├── dosleg-votes.ts
│   │       ├── read-ameli.ts
│   │       ├── read-dosleg.ts
│   │       ├── read-odsen.ts
│   │       ├── read-senat.ts
│   │       ├── staging.ts
│   │       └── vote-amendment-links.ts
│   └── index.ts
├── tests/
│   ├── helpers/
│   │   └── tool-snapshot.ts
│   ├── ingest/
│   │   ├── archive-fixture.ts
│   │   ├── copy-import.test.ts
│   │   ├── dossier-bridge.test.ts
│   │   ├── exports-fixture.ts
│   │   ├── lifecycle.test.ts
│   │   ├── normalize-assemblee-member.test.ts
│   │   ├── read-assemblee.test.ts
│   │   ├── read-odsen.test.ts
│   │   ├── record-integrity.test.ts
│   │   ├── senat-fixture.ts
│   │   └── source-files.test.ts
│   ├── integration/
│   │   └── skills.test.ts
│   ├── mirror/
│   │   └── data-dir.test.ts
│   └── tools/
│       ├── amendment-group-facets.test.ts
│       ├── amendment-pagination.test.ts
│       ├── amendment-selectors.test.ts
│       ├── dossier-filters.test.ts
│       ├── group-selectors.test.ts
│       ├── http-search.test.ts
│       ├── live-amendment.test.ts
│       ├── member-constituencies.test.ts
│       ├── member-dissent.test.ts
│       ├── parliament.test.ts
│       ├── search-child-failure.test.ts
│       └── vote-options.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
