/**
 * @fileoverview Resolve the public identifiers used across parliamentary queries.
 * @module services/parliament/identifiers
 */
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';

export const identifierGuide = {
  member:
    'Assemblée PA ID, six-character Sénat matricule, or official profile URL (Assemblée /dyn/deputes/PA<digits>, Sénat /senateur/<slug><matricule>.html).',
  dossier: 'Assemblée DLR UID, Sénat dossier signet, or official dossier URL from either chamber.',
  vote: 'Assemblée VTANR UID, scrYYYY-N, or official roll-call URL (Assemblée /dyn/<legislature>/scrutins/<number>, Sénat /scrutin-public/YYYY/scrYYYY-N.html).',
  amendment:
    'Assemblée AMANR UID, official Assemblée amendment URL (/dyn/<legislature>/amendements/AMANR…), or senat:amd:<numeric amendment ID>. Filed amendment numbers and Sénat amendment URLs alone are ambiguous.',
  text: 'Assemblée document UID of the form <letters>ANR<digit>… (such as PIONANR5L17BTC2915), or Sénat deposited/commission senat:YYYY:<text number> (with YYYY the start of the deposit session; leading zeros on Sénat numbers are normalized). No amendment is filed under a dossier signet, a Sénat text file name, an Assemblée SNR UID for a Sénat text, or an adopted text senat:tas:YYYY:<number>.',
};

export function invalid(field: string, message: string, hint?: string): never {
  throw validationError(message, {
    field,
    reason: 'invalid_selector',
    ...(hint && { recovery: { hint } }),
  });
}

/** Route identifier syntax errors to the guide independently of the calling tool. */
export function invalidIdentifier(field: string, message: string): never {
  return invalid(
    field,
    message,
    'Call frparl_list_reference with topic identifiers for accepted forms.',
  );
}

function parseOfficialUrl(s: string): URL | undefined {
  if (!s.includes('://')) return undefined;
  const url = URL.parse(s);
  if (
    !url ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !/^(?:www\.)?(?:assemblee-nationale|senat)\.fr$/i.test(url.hostname)
  )
    return undefined;
  return url;
}

function officialUrl(s: string, field: string): URL | undefined {
  if (!s.includes('://')) return undefined;
  const url = parseOfficialUrl(s);
  if (!url) invalidIdentifier(field, 'Use an official Assemblée nationale or Sénat URL.');
  return url;
}

function parseAssembleeAmendmentUid(
  value: string,
): { id: string; legislature: string } | undefined {
  const upper = value.toUpperCase();
  if (!/^[A-Z0-9]+$/.test(upper)) return undefined;
  const prefix = /^AMANR\d+L(\d+)PO(\d+)/.exec(upper);
  const tail = /N\d+$/.exec(upper);
  if (!prefix?.[1] || !prefix[2] || !tail) return undefined;
  if (tail.index < prefix[0].length || (tail.index === prefix[0].length && prefix[2].length < 2))
    return undefined;
  return { id: upper, legislature: prefix[1] };
}
const matricule = /(?:\d{5}[A-Z0-9]|\d{4}[A-Z]\d)$/i;
/**
 * Assemblée document UID: letters, then ANR (an Assemblée text) or SNR (a Sénat text), then a digit.
 * AMANR… and VTANR… also fit, so callers test their own families first.
 */
const documentUid = /^[A-Z]+(ANR|SNR)\d/i;
/**
 * Bare Sénat dossier signet: letter-led like ppl25-265 (the same shape as a Sénat text file name),
 * or the older digit-led form like 99-1124.
 */
const signet = /^(?:[a-z][\w-]*|\d{2}-\d+)$/i;

function isBareMemberId(value: string): boolean {
  return /^PA\d+$/i.test(value) || (value.length === 6 && matricule.test(value));
}

function stripLeadingZeros(digits: string): string {
  return digits.replace(/^0+(?=\d)/, '');
}

/** Validate a bare Sénat text number and strip leading zeros while keeping "0" intact. */
export function senatTextNumber(value: string): string {
  if (!/^\d+$/.test(value))
    invalid('text_number', 'Use the Sénat text number without its session.');
  return stripLeadingZeros(value);
}

/** Normalize an Assemblée document UID or Sénat deposited/commission text ID, rejecting wrong-family IDs. */
export function textId(value: string): string {
  if (/^senat:tas:/i.test(value))
    invalid(
      'text_id',
      'Sénat adopted text IDs (senat:tas:YYYY:<number>) are published outcomes and do not carry amendments.',
      'Use the reading’s deposited or commission senat:YYYY:<number> text ID from frparl_get_dossier with sections ["texts"].',
    );
  if (/^senat:amd:/i.test(value))
    invalid(
      'text_id',
      'Expected a text ID, not a Sénat amendment ID.',
      'Use frparl_get_amendment for amendment IDs, or supply an Assemblée document UID or senat:YYYY:<number> text ID.',
    );
  const senatMatch = /^senat:(\d{4}):(\d+)$/i.exec(value);
  if (senatMatch?.[1] && senatMatch[2])
    return `senat:${senatMatch[1]}:${stripLeadingZeros(senatMatch[2])}`;
  if (/^DLR\d/i.test(value))
    invalid(
      'text_id',
      'Expected a text ID, not a legislative dossier ID.',
      'Pass this ID in dossier_id, or call frparl_get_dossier and use a texts[].public_id of the form <letters>ANR<digit>… or senat:YYYY:<number> in text_id.',
    );
  if (/^AMANR\d/i.test(value))
    invalid(
      'text_id',
      'Expected a text ID, not an Assemblée amendment ID.',
      'Use frparl_get_amendment for amendment IDs, or supply an Assemblée document UID or senat:YYYY:<number> text ID.',
    );
  if (/^VTANR\d/i.test(value) || /^scr\d{4}-\d+$/i.test(value))
    invalid(
      'text_id',
      'Expected a text ID, not a roll-call vote ID.',
      'Use frparl_get_vote for vote IDs, or supply an Assemblée document UID or senat:YYYY:<number> text ID.',
    );
  if (isBareMemberId(value))
    invalid(
      'text_id',
      'Expected a text ID, not a member ID.',
      'Pass this ID in author_id or use frparl_get_member, or supply an Assemblée document UID or senat:YYYY:<number> text ID.',
    );
  const document = documentUid.exec(value);
  if (document?.[1]?.toUpperCase() === 'SNR')
    invalid(
      'text_id',
      'Expected the Sénat ID of a Sénat text, not the Assemblée SNR UID for it.',
      'In frparl_get_dossier texts, use the senat:YYYY:<number> public_id listed with the same number as this UID. A Sénat report or adopted text (senat:tas:) carries no amendments: use the reading’s deposited or commission senat:YYYY:<number> text, or pass the dossier in dossier_id.',
    );
  if (document && /^[A-Z0-9-]+$/i.test(value)) return value.toUpperCase();
  // Any bare word lands here, not just signets, so the wording states the rules rather than naming the input.
  if (!document && signet.test(value))
    invalid(
      'text_id',
      'Expected an Assemblée document UID or senat:YYYY:<number> text ID.',
      'Pass a Sénat dossier signet in dossier_id to search all of its readings. For one Sénat text, use its senat:YYYY:<number> ID from frparl_get_dossier texts; a Sénat file name such as ppl25-265 is senat:2025:265.',
    );
  return invalidIdentifier('text_id', 'Provide an Assemblée document UID or senat:YYYY:number.');
}

export function memberId(value: string): string {
  const url = officialUrl(value, 'member_id');
  if (url) {
    const path = url.hostname.endsWith('senat.fr')
      ? /^\/senateur(?:-3eme-republique)?\/[^/]*?((?:\d{5}[a-z0-9]|\d{4}[a-z]\d))\.html$/i
      : /^\/dyn\/deputes\/(PA\d+)\/?$/i;
    const match = path.exec(url.pathname);
    if (match?.[1]) return match[1].toUpperCase();
  } else if (isBareMemberId(value)) return value.toUpperCase();
  return invalidIdentifier('member_id', identifierGuide.member);
}

export function sessionStart(value: string): string {
  const match = /^(\d{4})(?:-(\d{4}))?$/.exec(value);
  if (!match?.[1] || (match[2] && Number(match[2]) !== Number(match[1]) + 1))
    invalid(
      'session',
      'Use a four-digit session start year or consecutive YYYY-YYYY years.',
      'For the 2025–2026 session, supply 2025 or 2025-2026.',
    );
  return match[1];
}

export function voteId(value: string): string {
  if (/^VTANR5L\d+V\d+$/i.test(value)) return value.toUpperCase();
  if (/^scr\d{4}-\d+$/i.test(value)) return value.toLowerCase();
  const url = officialUrl(value, 'vote_id');
  if (url?.hostname.endsWith('senat.fr')) {
    const match = /^\/scrutin-public\/(\d{4})\/(scr(\d{4})-\d+)\.html$/i.exec(url.pathname);
    if (match && match[1] === match[3] && match[2]) return match[2].toLowerCase();
  } else if (url) {
    const match = /^\/dyn\/(\d+)\/scrutins\/(\d+)\/?$/i.exec(url.pathname);
    if (match) return `VTANR5L${match[1]}V${match[2]}`;
  }
  return invalidIdentifier('vote_id', identifierGuide.vote);
}

export function amendmentId(value: string): string | undefined {
  const bare = parseAssembleeAmendmentUid(value);
  if (bare) return bare.id;
  if (/^senat:amd:\d+$/i.test(value)) return value.toLowerCase();
  const url = parseOfficialUrl(value);
  if (!url?.hostname.endsWith('assemblee-nationale.fr')) return undefined;
  const match = /^\/dyn\/(\d+)\/amendements\/([^/]+)\/?$/i.exec(url.pathname);
  if (!match?.[1] || !match[2]) return undefined;
  const parsed = parseAssembleeAmendmentUid(match[2]);
  return parsed && parsed.legislature === match[1] ? parsed.id : undefined;
}

export function dossierId(db: SqliteHandle, value: string): string {
  const url = officialUrl(value, 'dossier_id');
  if (url) {
    if (url.hostname.endsWith('senat.fr')) {
      const match = /^\/dossier-legislatif\/([\w-]+)\.html$/i.exec(url.pathname);
      if (match?.[1]) return match[1].toLowerCase();
    } else {
      const match = /^\/(?:dyn\/)?(\d+)\/dossiers\/([\w-]+?)(?:\.asp)?\/?$/i.exec(url.pathname);
      if (match?.[2]) {
        if (/^DLR5L\d+N\d+$/i.test(match[2])) return match[2].toUpperCase();
        return (
          db
            .prepare<{ id: string }>(
              "SELECT id FROM dossiers WHERE chamber='assemblee' AND legislature=? AND slug=? COLLATE NOCASE",
            )
            .get(match[1] ?? '', match[2])?.id ?? value
        );
      }
    }
  } else {
    if (/^DLR5L\d+N\d+$/i.test(value)) return value.toUpperCase();
    if (/^AMANR/i.test(value) || /^senat:amd:/i.test(value))
      invalid(
        'dossier_id',
        'Expected a dossier ID, not an amendment ID.',
        'Use frparl_get_amendment for amendment IDs, or supply a dossier ID from frparl_search_dossiers.',
      );
    if (/^VTANR/i.test(value) || /^scr\d{4}-\d+$/i.test(value))
      invalid(
        'dossier_id',
        'Expected a dossier ID, not a roll-call vote ID.',
        'Use frparl_get_vote for vote IDs, or supply a dossier ID from frparl_search_dossiers.',
      );
    if (isBareMemberId(value))
      invalid(
        'dossier_id',
        'Expected a dossier ID, not a member ID.',
        'Use member_id, author_id, or frparl_get_member for member IDs, or supply a dossier ID from frparl_search_dossiers.',
      );
    if (/^senat:/i.test(value) || documentUid.test(value))
      invalid(
        'dossier_id',
        'Expected a dossier ID, not a text ID.',
        'Use text_id in frparl_search_amendments for text IDs, or supply a dossier ID from frparl_search_dossiers.',
      );
    if (signet.test(value) && !/^DLR/i.test(value)) return value.toLowerCase();
  }
  return invalidIdentifier('dossier_id', identifierGuide.dossier);
}

/** Return the requested key and both verified aliases when the chambers publish a cross-reference. */
export function linkedIds(db: SqliteHandle, kind: 'member' | 'dossier', id: string): string[] {
  const bridge = db
    .prepare<{ an_id: string; sn_id: string }>(
      `SELECT an_id,sn_id FROM ${kind}_bridge WHERE an_id=? OR sn_id=?`,
    )
    .get(id, id);
  return bridge ? [bridge.an_id, bridge.sn_id] : [id];
}
