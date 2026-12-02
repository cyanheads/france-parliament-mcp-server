<div align="center">
  <h1>@cyanheads/france-parliament-mcp-server</h1>
  <p><b>Search deputies, senators, bills, roll-call votes, and amendments from France's Assemblée nationale and Sénat via MCP. STDIO or Streamable HTTP.</b><br>9 Tools</p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/france-parliament-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.4.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/france-parliament-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/france-parliament-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/france-parliament-mcp-server/releases/latest/download/france-parliament-mcp-server.mcpb) [![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=france-parliament-mcp-server&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBjeWFuaGVhZHMvZnJhbmNlLXBhcmxpYW1lbnQtbWNwLXNlcnZlciJdfQ==) [![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=for-the-badge&logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22france-parliament-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Ffrance-parliament-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

Deputies, senators, legislative dossiers, roll-call votes, and amendments from the Assemblée nationale and Sénat open data. Search in French, follow a bill through both chambers, see how a member or political group voted, and read amendment text with its official links. The tools read a local SQLite mirror that the package's own CLI builds and refreshes, and the server runs as a stdio process or a local Streamable HTTP server.

The [caller guide](./skills/france-parliament-guide/SKILL.md) shows how to trace a bill through readings, find amendments to a specific text, and verify voting records. MCP clients can read it at `skill://france-parliament-guide/SKILL.md`.

### Tools

| Tool | Description |
|:---|:---|
| `frparl_search_members` | Find deputies and senators by name, chamber, status, group, department, or committee |
| `frparl_get_member` | Read a member's mandates, group and committee memberships, and recorded vote counts |
| `frparl_search_dossiers` | Find bills by title, origin, procedure, state, or date of the latest legislative act |
| `frparl_get_dossier` | Follow a bill's timeline across both chambers, with its texts and linked roll calls |
| `frparl_search_votes` | Find roll calls by title, dossier, date, or outcome, or list one member's voting record |
| `frparl_get_vote` | Read a roll call's tallies, group breakdown, corrections, and named positions |
| `frparl_search_amendments` | Find amendments by text, bill, author, group, article, stage, fate, or filing date |
| `frparl_get_amendment` | Read up to ten amendments in full: text, rationale, signers, related amendments, and votes |
| `frparl_list_reference` | Look up identifier formats, code tables, coverage, and mirror status |

## Capability reference

The `chamber` filter accepts `assemblee` or `senat`. For paginated searches, pass `next_offset` as the next call's `offset` with the same filters.

### `frparl_search_members` <sub>tool</sub>

- French `query` words plus `chamber`, `status` (`current` / `former`), `group`, `department`, and `committee` filters; 25 rows per page by default, up to 100, continued via `next_offset`
- Rows carry the `id` for `frparl_get_member`, `other_id` when the chambers publish a link to the same person, and the current or last known group and constituency

---

### `frparl_get_member` <sub>tool</sub>

- One `id`: an Assemblée `PA…` ID, a Sénat matricule, or an official Sénat profile URL
- A well-formed unknown ID returns `found: false`; otherwise identity records for one or both chambers, dated mandates, group and committee memberships, and `recorded_positions` counts by chamber

---

### `frparl_search_dossiers` <sub>tool</sub>

- French title `query` plus `origin` (`assemblee`, `senat`, `gouvernement`), `procedure` (a code from the `procedures` reference topic or a procedure value from a search result), `state` (`in_progress`, `adopted`, `promulgated`, `rejected`, `withdrawn`, `lapsed`, `merged`), and `from_date` / `to_date` on the latest legislative act; 25 rows per page by default, up to 100
- A bill both chambers link to appears once, with `assemblee_id`, `senat_id`, and the `link_source` that joined them (`senatChemin`, `url_an`, or `none`)

---

### `frparl_get_dossier` <sub>tool</sub>

- One `id`: an Assemblée `DLR…` UID, a Sénat signet, or an official dossier URL from either chamber
- Returns `found`, the chamber records, the merged timeline, linked texts, official citations, and the newest 25 linked roll calls; `vote_total` counts them all, and `vote_continuation` is a ready `frparl_search_votes` call when more remain

---

### `frparl_search_votes` <sub>tool</sub>

- `query`, `chamber`, `dossier_id`, `member_id`, `outcome` (`adopted` / `rejected`), and `from_date` / `to_date`; `type` (`ordinaire`, `solennel`, `censure`) applies to the Assemblée and `amendment_number` to the Sénat; 25 rows per page by default, up to 100
- With `member_id`, rows add the member's `position`, `group_code`, `group_majority`, and `majority_provenance`; the `position` (`pour`, `contre`, `abstention`, or `non_votant`) and `against_group` filters require `member_id`, and `against_group` keeps positions that differ from a known group majority, excluding non-votes explicitly attributed to parliamentary or government office. Member rows include the published Assemblée `cause` or Sénat `status`

---

### `frparl_get_vote` <sub>tool</sub>

- One `id` (an Assemblée `VTANR…` UID, `scrYYYY-N`, or an official Sénat vote URL), or the Sénat `session` and `number`
- Official tallies, group breakdowns, corrections, and linked amendments; Sénat group totals are derived from dated group memberships
- Named positions page separately: `positions_limit` defaults to 25, up to 600, with `offset` / `next_offset` and `position` / `group` filters

---

### `frparl_search_amendments` <sub>tool</sub>

- `query` over the amendment text plus `chamber`, a text (`text_id`, or Sénat `session` with `text_number`), `dossier_id`, `author_id` (cosigners match too), `group`, `article`, `stage` (`commission` or `séance`, also accepted as `seance`), `fate` (`adopted`, `rejected`, `withdrawn`, `not_moved`, or `inadmissible`), and filing `from_date` / `to_date`
- Rows carry the normalized `fate` beside the published `raw_fate`; 25 rows per page by default, up to 100
- `include_text` adds the full `dispositif` and `expose` to each row and lowers the page to 10 by default, up to 25

---

### `frparl_get_amendment` <sub>tool</sub>

- `ids` in request order, as Assemblée `AMANR…` UIDs or `senat:amd:<number>`; the first ten are resolved, and the rest come back in `remaining_ids` with a ready `continuation`
- Malformed strings appear in `invalid` with the accepted forms. A request containing only malformed IDs returns `invalid_selector`.
- An Assemblée ID missing from the mirror is fetched live from the Assemblée open-data feed; `not_found` lists confirmed misses, and `failures` lists IDs whose live lookup could not finish (`live_amendment_unavailable`), which can be retried

---

### `frparl_list_reference` <sub>tool</sub>

- One `topic`: `identifiers`, `coverage`, `data_status`, `groups`, `procedures`, `act_codes`, `vote_codes`, `organ_types`, or `amendment_fates`
- `data_status` lists each source's revision, last successful import, and last error; `coverage` adds the observed date ranges and record counts to the published baseline
- Before the first import, `identifiers`, `data_status`, `coverage` (baseline only), and `vote_codes` still answer; the other topics return no rows and a notice with the `mirror:init` command

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Parliament-specific:

- Local SQLite mirror built and refreshed by the package's CLI (`mirror:init`, `mirror:refresh`, `mirror:top-up`, `mirror:verify`); each request reads one published snapshot while a refresh builds the next
- Assemblée nationale: the 17th-legislature exports, including dossiers carried over from earlier legislatures and the earlier mandates of members in that roster; recorded roll calls start in October 2024, and `mirror:top-up` adds new and republished amendments since the last bulk export
- Sénat: senators since 1958, dossiers since October 1977 (some adopted texts from October 1958), roll calls since October 2006, and amendments filed in séance since October 2001 and in commission since about October 2010
- Records from the two chambers are joined only where an official identifier links them; matching names or titles never merge records
- Unofficial service. Data comes from [Assemblée nationale open data](https://data.assemblee-nationale.fr/) and [Sénat open data](https://data.senat.fr/), under the [Assemblée licence](https://data.assemblee-nationale.fr/licence-ouverte-open-licence) and the [Sénat licence](https://data.senat.fr/licence/)

Agent-friendly output:

- Provenance in search and detail responses: `sources` with each dataset's last update, the snapshot's `coverage`, `refresh_warnings` after a failed refresh, and official record URLs, rendered as links in `content[]`
- Typed misses: detail tools return `found: false` for a well-formed unknown ID, and `frparl_get_amendment` separates confirmed misses (`not_found`) from retryable live-lookup failures (`failures`)
- Search echo: `selectors`, `effective_limit`, and `notices` naming clamped limits, coverage gaps, and next steps after an empty result
- `content[]` carries the same record as `structuredContent` in a JSON block, with French text as published

## Getting started

Add it to Claude Code:

```sh
claude mcp add france-parliament-mcp-server -- npx -y @cyanheads/france-parliament-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "france-parliament-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/france-parliament-mcp-server"]
    }
  }
}
```

The tools read a local mirror of the official open data, which needs no API key. With Node.js 24 or later, build it once from a terminal before the first search:

```sh
npx -y @cyanheads/france-parliament-mcp-server mirror:init
```

The published snapshot takes about 8 GB, and the import needs room beyond that for the downloaded archives and a staging copy; the CLI checks free space before it writes. Until the first import finishes, `frparl_list_reference` answers and the other tools fail with `mirror_not_ready`.

The mirror lives in `~/.local/share/france-parliament-mcp-server`, and the Claude Desktop bundle reads the same one. To keep it elsewhere, set `FRPARL_DATA_DIR` to the same absolute path in the terminal and in the client config. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `FRPARL_DATA_DIR` | Absolute path to the mirror directory, shared by the CLI and the server. | `~/.local/share/france-parliament-mcp-server` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | MCP endpoint path over HTTP. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | Set `true` to send a summary of tool calls to the server's author, daily and at shutdown. | `false` |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher, and Node.js v24+ for the `start:*` scripts.

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/france-parliament-mcp-server.git
  cd france-parliament-mcp-server && bun install
  ```

- **Build, import the mirror, and run**:

  ```sh
  # One-time build and first import
  bun run rebuild
  bun dist/index.js mirror:init

  # Run the built server
  bun run start:stdio
  # or serve http://127.0.0.1:3010/mcp
  bun run start:http
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -v frparl-mirror:/usr/src/app/.mirror ghcr.io/cyanheads/france-parliament-mcp-server:latest bun dist/index.js mirror:init
docker run --rm -p 127.0.0.1:3010:3010 -v frparl-mirror:/usr/src/app/.mirror ghcr.io/cyanheads/france-parliament-mcp-server:latest
```

The first command builds the mirror in the `frparl-mirror` volume, and the second serves from it; a bind mount instead of a named volume must be writable by the image's `bun` user. The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/france-parliament-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-v", "frparl-mirror:/usr/src/app/.mirror", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/france-parliament-mcp-server:latest"]`. To build locally, `docker build -t france-parliament-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

### Mirror maintenance

```sh
npx -y @cyanheads/france-parliament-mcp-server mirror:refresh  # Import updated bulk archives
npx -y @cyanheads/france-parliament-mcp-server mirror:top-up   # Add Assemblée amendments published since the bulk export
npx -y @cyanheads/france-parliament-mcp-server mirror:verify   # Check the active snapshot and print counts
```

`mirror:top-up` checks today's and yesterday's Assemblée publication lists in Paris time. Over stdio nothing refreshes on its own, so run these on your own schedule. Over HTTP the server runs `mirror:refresh` daily at 04:20 and `mirror:top-up` at the top of every hour, in the server's time zone. A refresh builds a new snapshot beside the active one and switches to it only after the import validates, so a failed refresh leaves the previous snapshot serving.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point; also dispatches the `mirror:*` commands. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) and the shared schemas and rendering in `parliament-tool.ts`. |
| `src/services/assemblee` | Assemblée nationale archive readers and normalizers. |
| `src/services/senat` | Sénat roster readers and the import of its SQL dumps. |
| `src/services/mirror` | Downloads, snapshot builds and publication, and the HTTP refresh schedule. |
| `src/services/parliament` | Identifiers, the SQLite schema, and the read queries behind each tool. |
| `tests/` | Ingestion and tool tests. |
| `docs/design.md` | Sources, identifier rules, schema, and ingestion design. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Tools read the published snapshot; only the `mirror:*` commands write the mirror
- Register new tools in the `createApp()` arrays in `src/index.ts`
- Import source data: validate raw → normalize to domain rows → return the output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
