<div align="center">
  <h1>@cyanheads/france-parliament-mcp-server</h1>
  <p><b>Search deputies, senators, bills, roll-call votes, and amendments from France's Assemblée nationale and Sénat via MCP. STDIO or Streamable HTTP.</b><br>9 Tools</p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.5-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/france-parliament-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/france-parliament-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/france-parliament-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/france-parliament-mcp-server/releases/latest/download/france-parliament-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22france-parliament-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Ffrance-parliament-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://france-parliament.caseyjhand.com/mcp](https://france-parliament.caseyjhand.com/mcp)

</div>

---

## Overview

Deputies, senators, legislative dossiers, roll-call votes, and amendments from the Assemblée nationale and Sénat open data. Search in French, follow a bill through both chambers, see how a member or political group voted, and read amendment text with its official links. The tools read a local SQLite mirror that the package's own CLI builds and refreshes, and the server runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above.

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
| `frparl_search_amendments` | Find amendments by published number, text, bill, author, group, article, stage, fate, or filing date |
| `frparl_get_amendment` | Read up to ten amendments (full or by selected section): text, rationale, signers, related amendments, and votes |
| `frparl_list_reference` | Look up identifier formats, code tables, coverage, and mirror status |

## Capability reference

The `chamber` filter accepts `assemblee` or `senat`. For paginated searches, pass `next_offset` as the next call's `offset` with the same filters.

### `frparl_search_members` <sub>tool</sub>

- French `query` words plus `chamber`, `status` (`current` / `former`), `group`, `department`, and `committee` filters; 25 rows per page by default, up to 100, continued via `next_offset`
- `department` accepts French department or Sénat constituency names and INSEE department or territory codes, including `2A` and `971`; single-digit codes `1`–`9` are zero-padded to `01`–`09`, recognized full INSEE department and overseas names resolve to their exact code across both chambers (including `La Réunion`/`Réunion` → `974`, `Îles Wallis et Futuna`/`Wallis-et-Futuna` → `986`, `Français établis hors de France` → `099`/`99`, and `Saint-Martin`/`978` matching Assemblée's joint `977` seat), and partial or historical names match by word. `99` or `099` selects members representing French citizens abroad in both chambers (Assemblée rows keep `department_code: "099"`, Sénat rows keep `null`).
- Non-blank punctuation-only values for `group`, `department`, or `committee` reject with `invalid_selector`; blank values are treated as omitted.
- Rows carry the `id` for `frparl_get_member`, `other_id` when the chambers publish a link to the same person, and the current or last known group and constituency

---

### `frparl_get_member` <sub>tool</sub>

- One `id`: an Assemblée `PA…` ID, a Sénat matricule, or an official member profile URL from either chamber
- A well-formed unknown ID returns `found: false`; otherwise identity records for one or both chambers, dated mandates, group and committee memberships, and `recorded_positions` counts by chamber
- Use `sections` to request any of `identities`, `mandates`, `memberships`, and `recorded_positions`. Omit it for all four, or pass `[]` to check the ID alone.

---

### `frparl_search_dossiers` <sub>tool</sub>

- French title `query` plus `origin` (`assemblee`, `senat`, `gouvernement`), `procedure` (a code from the `procedures` reference topic or a procedure value from a search result), `state` (`in_progress`, `adopted`, `promulgated`, `rejected`, `withdrawn`, `lapsed`, `merged`), and `from_date` / `to_date` on the latest legislative act; 25 rows per page by default, up to 100
- Activity is measured as of the snapshot publication date in Paris. `last_date` and `last_stage` describe the latest dated act through that day. `next_date` and `next_stage` identify the earliest scheduled act after it.
- A bill both chambers link to appears once, with `assemblee_id`, `senat_id`, and the `link_source` that joined them (`senatChemin`, `url_an`, or `none`)

---

### `frparl_get_dossier` <sub>tool</sub>

- One `id`: an Assemblée `DLR…` UID, a Sénat signet, or an official dossier URL from either chamber (wrong-family IDs, including every `<letters>ANR|SNR<digit>…` document UID, reject with `invalid_selector`)
- Optional `sections` selects `dossiers`, `timeline`, `texts`, `event_texts`, or `votes`. Omit it for the full record. A selected record always carries `id` and `link_source`, and `votes` includes its count and continuation.
- Optional `timeline_detail` (`full` default, or `compact`) controls timeline verbosity when `timeline` is included: `full` keeps raw source act fields, while `compact` returns core timeline fields only. In both modes, Assemblée timeline acts include read-time derived `conclusion`, `conclusion_code`, and `vote_ids` when present.
- Returns `found`, the chamber records, the merged timeline, linked texts (Sénat adopted texts carry `public_id: "senat:tas:<session>:<number>"`, distinct from deposited and commission `senat:<session>:<number>` texts), official citations, and the newest 25 linked roll calls; `vote_total` counts them all, and `vote_continuation` is a ready `frparl_search_votes` call when more remain

---

### `frparl_search_votes` <sub>tool</sub>

- `query`, `chamber`, `dossier_id` (rejecting wrong-family IDs, including every `<letters>ANR<digit>…` or `<letters>SNR<digit>…` document UID, with `invalid_selector`), `member_id`, `outcome` (`adopted` / `rejected`), and `from_date` / `to_date`; `type` (`ordinaire`, `solennel`, `censure`) applies to the Assemblée and `amendment_number` to the Sénat; 25 rows per page by default, up to 100. Multi-dossier votes (such as Article 49.3 censure motions) match any linked `dossier_id` and return all linked IDs in `dossier_ids` with `dossier_id: null`. Unlinked ordinary Assemblée votes whose sitting (`reunionRef`) matches a single dossier carry sitting-level `vote_link: "seance_ref"` (alongside Sénat `date_seance`; existing official links, shared sittings, `solennel`, and `censure` votes stay unchanged).
- With `member_id`, rows add the member's `position`, `group_code`, `group_majority`, and `majority_provenance`; the `position` (`pour`, `contre`, `abstention`, or `non_votant`) and `against_group` filters require `member_id`, and `against_group` compares Assemblée positions to `counted_majority` (the unique plurality of the original pour, contre and abstention counts) and Sénat positions to the derived group majority, excluding Non inscrits (`NI`) in both chambers, non-votes explicitly attributed to parliamentary or government office, and non-votes by the serving President of the Sénat. Member rows include the published Assemblée `cause` or Sénat `status`. Every row carries `has_corrections` (whether the chamber published a correction to the whole roll call). On Assemblée rows of a member search, `corrected_position` reports the position the deputy declared in a published correction beside the recorded `position`, without applying it; it is null when no correction names the deputy and absent on Sénat rows (their corrections are free text in `frparl_get_vote`) and where the stored entries cannot settle it. When `against_group: true`, the response adds top-level `comparable_positions` and `not_comparable_positions` across all pages (`NI` and excluded institutional non-votes are excluded from both) plus an evaluability notice whenever eligible positions lack a usable group majority.
- Set `include_groups: true` to return a compact group breakdown for each roll call on the page. Groups retain their recorded tallies, majority and provenance. Assemblée groups also carry the majority calculated from the counts.

---

### `frparl_get_vote` <sub>tool</sub>

- One `id` (an Assemblée `VTANR…` UID, `scrYYYY-N`, or an official roll-call URL from either chamber), or the Sénat `session` and `number`
- Official tallies, linked `dossier_ids`, group breakdowns (with coalesced Sénat roster labels), corrections, and linked amendments; Sénat group totals are derived from dated group memberships
- Set `against_group: true` to page through named positions that differ from a known group majority. It uses the same exclusions as member dissent searches and combines with `group` and `position` before counting; `vote` adds `comparable_positions` and `not_comparable_positions` (`NI` and excluded institutional non-votes are excluded from both) plus an evaluability notice when any eligible position lacks a usable group majority.
- Named positions page separately: `positions_limit` defaults to 25, up to 600, with `offset` / `next_offset` and `position` / `group` filters (`group` also matches verified Sénat AMELI aliases on the vote date and dated Assemblée group codes/labels on anonymous `PO0` votes; non-blank punctuation-only `group` values reject with `invalid_selector` while blank values stay omitted)

---

### `frparl_search_amendments` <sub>tool</sub>

- `query` over the amendment text plus `chamber`, a text (`text_id`, or Sénat `session` with `text_number`), `dossier_id`, `author_id` (cosigners match too) with optional `author_role` (`lead` or `cosigner`, which requires `author_id`), `group`, `article`, `stage` (`commission` or `séance`, also accepted as `seance`), `fate` (`adopted`, `rejected`, `withdrawn`, `not_moved`, `inadmissible`, or `fell`), and filing `from_date` / `to_date`
- Sénat text selectors (`text_id` and `text_number`) strip leading zeros (echoing the canonical `text_id` and `text_number`), while Assemblée document UIDs preserve leading zeros. `text_id` accepts only an Assemblée document UID of the form `<letters>ANR<digit>…` or a Sénat `senat:YYYY:<number>` ID. It rejects dossier signets, Sénat text file names (`ppl25-265` is `senat:2025:265`), adopted Sénat text IDs (`senat:tas:...`, pointing to the reading's deposited or commission text), and Assemblée `SNR` UIDs for Sénat texts (use the `senat:YYYY:<number>` `public_id` listed with the same `number` in `frparl_get_dossier` texts, or the reading's deposited or commission text for a Sénat report or adopted text). `dossier_id` rejects every document UID, and other wrong-family IDs reject with `invalid_selector` on both selectors.
- Use `number` for an exact published number within a dossier or text. A base number and its rectified spellings (including Assemblée ordinal forms such as `(2ème Rect)` / `(2e rect.)` and Sénat `rectifié` / `rect.` forms) find the same filings. Prefixes such as `II-` and `COM-` matter. The Sénat vote filter `amendment_number` also accepts rectified spellings.
- Search and coverage exclude superseded Sénat revisions on schema v3 and later. Pre-v3 snapshots include historical filings and return an upgrade notice on searches that can include Sénat rows. Older revision IDs remain readable in `frparl_get_amendment`.
- Sénat `group` accepts a published amendment code or a roster code supported by the filing label and date. Rows keep the published code. Pre-v4 snapshots recognize documented aliases. The next mirror refresh checks additional spellings against the dated roster.
- Request `facets` for counts by `chamber`, `stage`, `group_code`, `article`, or `fate`. Each breakdown covers every match, even when the page is empty. Missing values count under `null`. The group breakdown uses verified Sénat roster codes where available and combines equal codes across chambers. A literal group filter can also match filings counted under a verified alias.
- On an older mirror, include `text_id` or `dossier_id` when looking up a number. An unscoped number search scans the archive until the next mirror publication adds the number index.
- `fell` selects amendments marked `Tombé`. Pending and unclassified outcomes, including the Sénat’s `Satisfait ou sans objet`, retain a null `fate`. Rows carry both `fate` and `raw_fate`. Pages default to 25 rows, up to 100
- `include_text` adds the full `dispositif` and `expose` to each row and lowers the page to 10 by default, up to 25

---

### `frparl_get_amendment` <sub>tool</sub>

- `ids` in request order, as Assemblée `AMANR…` UIDs, official Assemblée amendment URLs (`/dyn/<legislature>/amendements/AMANR…`), or `senat:amd:<number>` (Sénat amendment URLs stay unsupported because one URL can span multiple revisions or texts); the first ten are resolved, and the rest come back in `remaining_ids` with a ready `continuation`
- Optional `sections` selects any of `text` (`dispositif` and `expose`), `signers`, `relations`, `votes`, and `detail` across both mirrored and live records. Omit it for all sections, or pass `[]` for base identity and lifecycle fields only; `continuation.args` preserves `sections`.
- Malformed strings appear in `invalid` with the accepted forms. A request containing only malformed IDs returns `invalid_selector`.
- A superseded Sénat filing carries `superseded: true` and, when the latest revision is unique, its ID in `superseded_by`. Both amendment tools preserve the published HTML markup and decode character references in the proposed wording and rationale where the text retains its meaning.
- An Assemblée ID missing from the mirror is fetched live from the Assemblée open-data feed; `not_found` lists confirmed misses, and `failures` lists IDs whose live lookup could not finish (`live_amendment_unavailable`), which can be retried

---

### `frparl_list_reference` <sub>tool</sub>

- One `topic`: `identifiers`, `coverage`, `data_status`, `groups`, `procedures`, `act_codes`, `vote_codes`, `organ_types`, or `amendment_fates`
- Optional `codes` looks up exact reference codes on the six code-keyed topics (`groups`, `procedures`, `act_codes`, `vote_codes`, `organ_types`, `amendment_fates`), returning matching rows plus `unknown_codes` for any requested codes absent from the table; omit or pass empty for the full table. Non-blank `codes` reject with `invalid_selector` on `identifiers`, `coverage`, and `data_status`.
- `data_status` lists each source's revision, last successful import, and last error, plus `published_at`, `etag`, `last_modified`, `md5`, and `generation` where the source reports them; `coverage` adds the observed date ranges and record counts to the published baseline
- Before the first import, `identifiers`, `data_status`, `coverage` (baseline only), and `vote_codes` still answer (`vote_codes` returns the rows the import publishes for the Sénat positions `posvot:1` to `posvot:4`, with `source_code` and `source_table`, and the Assemblée types and causes; Sénat `stavot:*` statuses appear after it); the other topics return no rows and a notice with the `mirror:init` command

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

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http france-parliament-mcp-server https://france-parliament.caseyjhand.com/mcp
```

Or run it locally:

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
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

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
