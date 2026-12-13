---
name: france-parliament-guide
description: Trace French parliamentary bills across readings, find amendments to the right text, and verify roll calls or a member's voting record with frparl_* tools.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.5"
---

## Scope

Use this keyless server to trace parliamentary proceedings, amendment filings, and recorded votes. For a complete debate transcript or the text of a promulgated law, follow the official document links in the dossier.

## Identifiers

| Start with | Carry forward |
| --- | --- |
| A person's name in `frparl_search_members` | The matched row's `id` (Assemblée PA ID or Sénat matricule) or the official member profile URL from either chamber. Use `other_id` as evidence of a cross-chamber identity only when supplied. |
| A bill title in `frparl_search_dossiers` or an official dossier URL | The search row's `id` or the official URL for `frparl_get_dossier`. Either chamber's dossier ID can drive follow-up searches when the records are explicitly linked. |
| A reading in `frparl_get_dossier` | Match the act's chamber and event ID in `event_texts`, then match that entry's chamber and text ID in `texts`. Use `public_id` for amendment search when it is present (pass `timeline_detail: "compact"` to scan timelines with Assemblée `conclusion`, `conclusion_code`, and `vote_ids` without raw act payloads). Sénat deposited and commission texts use `senat:<session>:<number>` (leading zeros on Sénat text numbers are normalized); adopted Sénat texts carry `senat:tas:<session>:<number>` and do not carry amendments, so use the reading's deposited or commission text ID instead. If the reading has no public ID, check the linked official documents for the text identifier. |
| A roll call in dossier detail, amendment detail, or `frparl_search_votes` | The roll call's `id` or its official roll-call URL for `frparl_get_vote`. |
| An amendment in `frparl_search_amendments` or a linked amendment in `frparl_get_vote` | The search row's `id`, an official Assemblée `/dyn/<legislature>/amendements/AMANR…` URL, or the vote's populated `amendments[].amendment_id` for `frparl_get_amendment`. On a historical Sénat filing, follow `superseded_by` to the latest revision when supplied. If search reports that the mirror includes older revisions, qualify counts accordingly. Sénat amendment URLs stay unsupported because one URL can span multiple revisions or texts. |

## Gates

- Before reporting that no record exists, use `frparl_list_reference` to check coverage and data status for the chamber, record family, and dates. Check refresh warnings and page through the relevant results. Qualify the finding by the source dates and any missing links.
- Treat an empty dossier-filtered search as a result about linked records. If a roll-call link is missing, search the vote title and dates independently. If an amendment link is missing, search the public text ID without also requiring the dossier. Verify candidates against the official records before attributing them.
- Treat both an Assemblée vote's `seance_ref` dossier link (ordinary `SPO` votes linked through a unique dossier on the sitting's `reunionRef`) and a Sénat vote's `date_seance` dossier link as sitting-level associations. Confirm the subject against the published roll call before calling it a vote on the bill. If the vote names an amendment without linking a filing, search amendments by `number` within the reading’s public text ID. Check the returned filing date, stage and ID before choosing among revisions. An Assemblée vote title alone cannot identify an amendment revision.
- Separate adoption from promulgation. For a claim that a bill became law, look for the promulgation date and official law or Journal officiel citation in dossier detail.

## Core chain

For amendments to an article at a particular reading, find the dossier, locate the corresponding text in the timeline, and search amendments for that public text ID and stage. Read the matched amendment IDs for the proposed wording, rationale, signers, and outcome. The member-based amendment search includes cosigners, so check the signer role before attributing authorship.

## Workflows

- **Votes on a bill.** Request `sections: ["votes"]` in dossier detail (or `sections: ["timeline"]` with `timeline_detail: "compact"` to inspect Assemblée `conclusion`, `conclusion_code`, and `vote_ids`), follow `vote_continuation` if present, then continue using the search pages. Check `vote_link`: Assemblée `seance_ref` and Sénat `date_seance` are sitting-level links whose subject must be confirmed against the published roll call. Multi-dossier votes (such as Article 49.3 censure motions) appear under both linked dossiers and list all linked IDs in `dossier_ids` (with `dossier_id: null`). To compare groups across roll calls, set `include_groups: true` on vote search. To identify members who broke ranks on one roll call, set `against_group: true` on vote detail, check `vote.comparable_positions`, `vote.not_comparable_positions`, and any evaluability notice, and follow `next_offset` through the matching positions. For an individual roll call, read the group breakdown, corrections, and named positions separately; `group` accepts verified Sénat AMELI aliases on the vote date and dated Assemblée group codes/labels on `PO0` votes. Corrections do not revise the published tallies.
- **A member's voting record.** Resolve their chamber identity and use `sections: ["mandates", "memberships"]` on member detail to check their office and group at the time of the vote. Use the member in `frparl_search_votes` to find recorded positions or departures from the group majority at the vote. For the Assemblée, compare the member’s position with `counted_majority`. The chamber’s published majority can disagree with its own tally. The Sénat majority is derived from dated memberships, and ties leave it unknown. The dissent filter requires a known majority and excludes Non inscrits (`NI`) positions in both chambers, non-votes attributed to an office by the source, and non-votes by the serving President of the Sénat (while ordinary member vote searches and `frparl_get_vote` `groups[]` keep `NI`). Check `comparable_positions`, `not_comparable_positions` (`NI` and excluded institutional non-votes are excluded from both), and notices when `against_group: true` so unevaluable votes (such as anonymous `PO0` blocks, ties, incomplete tallies, or unresolved groups) are not read as zero dissent. A president’s recorded vote still counts. An absent Assemblée position does not establish the member's absence.
- **Amendment counts on a bill.** Pass its dossier ID and the desired `facets` to amendment search. For adopted filings by group, use `fate: "adopted"`, `facets: ["group_code"]`, and `limit: 1`. Read the counts from the buckets. Set `chamber` when identical group codes in the two chambers must count separately.
- **Recent amendments.** If you already have an Assemblée AMANR UID, try `frparl_get_amendment` directly. It can resolve a recent publication before the mirror search indexes it. Use `sections` (`text`, `signers`, `relations`, `votes`, `detail`, or `[]` for base fields only) to narrow large batches across both mirrored and live lookups; `continuation.args` preserves `sections`. Follow the batch continuation and distinguish failed live lookups from completed misses.
