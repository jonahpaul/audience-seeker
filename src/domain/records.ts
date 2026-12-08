// Evidence records and the evidence file (docs/decisions/0004; contracts C01 for stored
// records, C02, the pure parts of C18, and the stored-state part of C09).
//
// Pure: no IO, no clock, no environment access. `today` is passed in. SHA-256 is computed
// with node:crypto, which is deterministic computation, not IO.
//
// An item that does not mention the subject leaves nothing behind. For one that does, only
// the excerpt and a hash of the searched text are kept, never the text itself (C18). An
// unknown date or address stays unknown: it is never filled in (C02).
//
// The decoder is written by hand, like the one in config.ts: every issue is built here from
// a fixed path made of schema key names and indices and a fixed code, so no value from the
// file can reach the error.
import { createHash } from 'node:crypto';

import { Result } from 'effect';

import { encodeCanonical } from './canonical.js';
import { MAX_AGE_DAYS_LIMIT, type Source, type SourceAuthority, type SourceId } from './config.js';
import { isRealDate, localDate } from './dates.js';
import {
  ABSENT,
  AUTHORITIES,
  checkVersion,
  hasUnknownKey,
  isRecord,
  Issues,
  oneOf,
  own,
  parseHttpUrl,
  requiredArray,
  requiredString,
  sourceIdOf,
  UNKNOWN,
} from './decoding.js';
import { cleanText, findSubject, type SubjectConfig } from './subject.js';

/** What an adapter produces for one entry of a source. Never stored. */
export interface FeedItem {
  readonly key: string; // the source's own id for the entry, or its link when it has no id
  readonly url: string | null;
  readonly title: string;
  readonly text: string; // plain text; adapters remove markup before this point
  readonly publishedAt: string | null; // an instant, as written by the source
}

export interface Evidence {
  readonly id: string;
  readonly source: SourceId;
  readonly authority: SourceAuthority;
  readonly itemKey: string;
  readonly url: string | null;
  readonly title: string;
  readonly publishedAt: string | null; // 'YYYY-MM-DDTHH:mm:ss.sssZ', or null when unknown
  readonly firstSeen: string; // 'YYYY-MM-DD'
  readonly match: 'name' | 'role_title' | 'keyword'; // 'keyword' since docs/decisions/0014
  readonly excerpt: string;
  readonly contentHash: string; // 64 lowercase hex characters
}

export type StateIssueCode =
  | 'missing'
  | 'wrong_type'
  | 'unknown_key'
  | 'invalid_value'
  | 'duplicate_id';

export interface StateError {
  readonly _tag: 'StateError';
  readonly issues: ReadonlyArray<{ readonly path: string; readonly code: StateIssueCode }>;
}

export interface MergeResult {
  readonly evidence: ReadonlyArray<Evidence>; // sorted by id
  readonly added: ReadonlyArray<string>; // ids, sorted
  readonly changed: ReadonlyArray<string>; // ids, sorted
}

const MAX_KEY_LENGTH = 500;
const MAX_URL_LENGTH = 2000;
const MAX_TITLE_CODE_POINTS = 200;
const ELLIPSIS = '…';
const MATCHES: ReadonlyArray<Evidence['match']> = ['name', 'role_title', 'keyword'];

/** SHA-256 of the text's UTF-8 bytes, as 64 lowercase hex characters. */
export const sha256Hex = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------
// Instants
// ---------------------------------------------------------------------------------------

/**
 * ISO 8601 with a time and an explicit offset: 'YYYY-MM-DDTHH:mm[:ss[.fff…]]' then 'Z' or
 * '±HH:MM'. Uppercase 'T' and 'Z' only.
 */
const ISO_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * The RFC 822 / RFC 1123 form RSS uses: an optional day name and comma, a one- or two-digit
 * day, a month name, a four-digit year, 'HH:MM' with optional ':SS', and a zone. Names are
 * matched without regard to case, as ABNF string literals are (RFC 5234).
 */
const RFC_822_INSTANT =
  /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),[ \t]*)?(\d{1,2})[ \t]+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[ \t]+(\d{4})[ \t]+(\d{2}):(\d{2})(?::(\d{2}))?[ \t]+(?:([+-])(\d{2})(\d{2})|(GMT|UT|Z|EST|EDT|CST|CDT|MST|MDT|PST|PDT))$/i;

const MONTHS: ReadonlyArray<string> = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

/** RFC 822's named zones, as minutes east of UTC. */
const ZONE_OFFSETS: Readonly<Record<string, number>> = {
  gmt: 0,
  ut: 0,
  z: 0,
  est: -5 * 60,
  edt: -4 * 60,
  cst: -6 * 60,
  cdt: -5 * 60,
  mst: -7 * 60,
  mdt: -6 * 60,
  pst: -8 * 60,
  pdt: -7 * 60,
};

/** The stored form of an instant. */
const STORED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Days from 1970-01-01 to a proleptic Gregorian date (month counts from 1). */
const daysFromCivil = (year: number, month: number, day: number): number => {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const shiftedMonth = (month + 9) % 12; // March is 0
  const dayOfYear = Math.floor((153 * shiftedMonth + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
};

interface Fields {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
  readonly offsetMinutes: number; // east of UTC
}

const pad = (value: number, width: number): string => String(value).padStart(width, '0');

/** The instant the fields name, as milliseconds since the epoch, or null if it does not exist. */
const millisOf = (f: Fields): number | null => {
  if (!isRealDate(`${pad(f.year, 4)}-${pad(f.month, 2)}-${pad(f.day, 2)}`)) return null;
  if (f.hour > 23 || f.minute > 59 || f.second > 59) return null;
  const days = daysFromCivil(f.year, f.month, f.day);
  const wall = ((days * 24 + f.hour) * 60 + f.minute) * 60_000 + f.second * 1000 + f.millisecond;
  return wall - f.offsetMinutes * 60_000;
};

/** A '±HH' '±MM' offset as minutes east of UTC, or null when out of range. */
const numericOffset = (sign: string, hours: string, minutes: string): number | null => {
  const h = Number(hours);
  const m = Number(minutes);
  if (h > 23 || m > 59) return null;
  return (sign === '-' ? -1 : 1) * (h * 60 + m);
};

const parseIso = (text: string): number | null => {
  const m = ISO_INSTANT.exec(text);
  if (m === null) return null;
  const [, year, month, day, hour, minute, second, fraction, sign, offH, offM] = m;
  const offsetMinutes = sign === undefined ? 0 : numericOffset(sign, offH ?? '', offM ?? '');
  if (offsetMinutes === null) return null;
  return millisOf({
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: second === undefined ? 0 : Number(second),
    // Digits past the millisecond are cut, never rounded, so the second never carries.
    millisecond: fraction === undefined ? 0 : Number(fraction.slice(0, 3).padEnd(3, '0')),
    offsetMinutes,
  });
};

const parseRfc822 = (text: string): number | null => {
  const m = RFC_822_INSTANT.exec(text);
  if (m === null) return null;
  const [, day, monthName, year, hour, minute, second, sign, offH, offM, zoneName] = m;
  const offsetMinutes =
    sign === undefined
      ? (ZONE_OFFSETS[(zoneName ?? '').toLowerCase()] ?? null)
      : numericOffset(sign, offH ?? '', offM ?? '');
  if (offsetMinutes === null) return null;
  return millisOf({
    year: Number(year),
    month: MONTHS.indexOf((monthName ?? '').toLowerCase()) + 1,
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: second === undefined ? 0 : Number(second),
    millisecond: 0,
    offsetMinutes,
  });
};

/**
 * The instant written in one of the two accepted forms, in milliseconds and in the stored
 * UTC form; null for anything else. Never uses the platform's lenient date parsing.
 */
export const readInstant = (
  text: string,
): { readonly millis: number; readonly utc: string } | null => {
  const millis = parseIso(text) ?? parseRfc822(text);
  if (millis === null) return null;
  // Built from a number, not parsed from text. A year pushed out of 0000..9999 by its offset
  // has no stored form, so it is unknown.
  const utc = new Date(millis).toISOString();
  return STORED_INSTANT.test(utc) ? { millis, utc } : null;
};

const DAY_MILLIS = 86_400_000;

/**
 * True when an entry is too old for its source's age limit (docs/decisions/0016, rules 2 and 3):
 * its publication instant, read exactly as the record reads it, lies more than `maxAgeDays` x
 * 24 h before `startMillis`. An entry exactly that old, or dated after the start, is not too old.
 * No date, or one that cannot be read, is never too old (C02). A limit that is not a whole
 * number from 1 to 3650 (a hand-built source; the decoder admits no other), or a start that is
 * not a safe integer, drops nothing.
 */
export const isTooOld = (
  publishedAt: string | null,
  maxAgeDays: number,
  startMillis: number,
): boolean => {
  if (!Number.isInteger(maxAgeDays) || maxAgeDays < 1 || maxAgeDays > MAX_AGE_DAYS_LIMIT) {
    return false;
  }
  if (!Number.isSafeInteger(startMillis) || publishedAt === null) return false;
  const instant = readInstant(publishedAt);
  return instant !== null && instant.millis < startMillis - maxAgeDays * DAY_MILLIS;
};

/** True for a stored instant: exactly 'YYYY-MM-DDTHH:mm:ss.sssZ' naming a real instant. */
const isStoredInstant = (text: string): boolean =>
  STORED_INSTANT.test(text) && readInstant(text)?.utc === text;

// ---------------------------------------------------------------------------------------
// From item to record
// ---------------------------------------------------------------------------------------

/** An absolute http or https URL without a user name or password, at most 2000 characters. */
export const isStorableUrl = (text: string): boolean => {
  if (text.length > MAX_URL_LENGTH) return false;
  const parsed = parseHttpUrl(text);
  return parsed !== null && parsed.username === '' && parsed.password === '';
};

const isUsableKey = (key: string): boolean => key !== '' && key.length <= MAX_KEY_LENGTH;

/** With the `u` flag, a surrogate matches only when it is not half of a pair. */
const UNPAIRED_SURROGATE = /\p{Cs}/u;

const hasUserInfo = (url: URL | null): boolean =>
  url !== null && (url.username !== '' || url.password !== '');

/** A scheme and the slashes after it; the authority, if any, starts where this ends. */
const SCHEME_AND_SLASHES = /^[A-Za-z][A-Za-z0-9+.-]*:[/\\]*/;

/**
 * The key with the user name and password removed when it parses as an absolute URL that
 * has them; any other key as it is. The user info is cut out of the text, so the rest of the
 * key stays as written. Should the parser still find user info in the result (a form the cut
 * does not foresee), the parser's own serialization without user info is used instead, so a
 * credential never reaches the record.
 */
const withoutUserInfo = (key: string): string => {
  const parsed = URL.parse(key);
  if (parsed === null || !hasUserInfo(parsed)) return key;
  const prefix = SCHEME_AND_SLASHES.exec(key)?.[0] ?? '';
  const rest = key.slice(prefix.length);
  const authorityEnd = rest.search(/[/\\?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const at = authority.lastIndexOf('@');
  if (prefix !== '' && at !== -1) {
    const cut = `${prefix}${rest.slice(at + 1)}`;
    const reparsed = URL.parse(cut);
    if (reparsed !== null && !hasUserInfo(reparsed)) return cut;
  }
  parsed.username = '';
  parsed.password = '';
  return parsed.href;
};

/**
 * The key a record is stored under: trimmed, well-formed (an unpaired surrogate would be
 * hashed as U+FFFD and collide with another key), without user info, non-empty and at most
 * 500 characters. Null when there is no such key.
 */
const storedKeyOf = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (UNPAIRED_SURROGATE.test(trimmed)) return null;
  const key = withoutUserInfo(trimmed);
  return isUsableKey(key) ? key : null;
};

/**
 * The cleaned text, cut to `limit` code points with '…' as the last one when it was cut.
 * Shared with the event record's text (docs/decisions/0017).
 */
export const cutText = (text: string, limit: number): string => {
  const cleaned = cleanText(text);
  const codePoints = Array.from(cleaned);
  if (codePoints.length <= limit) return cleaned;
  return `${codePoints.slice(0, limit - 1).join('')}${ELLIPSIS}`;
};

/** The cleaned title, cut to 200 code points with '…' as the last one when it was cut. */
const titleOf = (title: string): string => cutText(title, MAX_TITLE_CODE_POINTS);

/** 'ev-' followed by the first 24 hex characters of SHA-256 over the source id, a line feed, and the item key. */
export const evidenceId = (source: SourceId, itemKey: string): string =>
  `ev-${sha256Hex(`${source}\n${itemKey}`).slice(0, 24)}`;

/**
 * The evidence record for an item, or null when the item does not mention the subject
 * or has no usable key. `today` is the current date in the configured time zone.
 */
export const makeEvidence = (input: {
  readonly item: FeedItem;
  readonly source: Source;
  readonly subject: SubjectConfig;
  readonly timeZone: string;
  readonly today: string;
}): Evidence | null => {
  const { item, source, subject, timeZone, today } = input;
  const key = storedKeyOf(item.key);
  if (key === null) return null;

  const instant = item.publishedAt === null ? null : readInstant(item.publishedAt);
  const searched = `${item.title}\n${item.text}`;
  const hit = findSubject(searched, subject, {
    roleTitlesApply: source.roleTitlesApply,
    referenceDate: instant === null ? null : localDate(instant.millis, timeZone),
    // The source's extra terms (docs/decisions/0014). Every adapter path of the run comes here.
    // Rule 1 is held here too: terms count only on a lead source, even on one built by hand.
    ...(source.alsoMatch === undefined || source.authority !== 'permit'
      ? {}
      : { keywords: source.alsoMatch }),
  });
  if (hit === null) return null;

  return {
    id: evidenceId(source.id, key),
    source: source.id,
    authority: source.authority,
    itemKey: key,
    url: item.url !== null && isStorableUrl(item.url) ? item.url : null,
    title: titleOf(item.title),
    publishedAt: instant === null ? null : instant.utc,
    firstSeen: today,
    match: hit.kind,
    excerpt: hit.excerpt,
    contentHash: sha256Hex(cleanText(searched)),
  };
};

// ---------------------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------------------

/** Adds incoming records to the stored ones. Never drops a stored record. */
export const mergeEvidence = (
  stored: ReadonlyArray<Evidence>,
  incoming: ReadonlyArray<Evidence>,
): MergeResult => {
  const byId = new Map<string, Evidence>();
  for (const record of stored) byId.set(record.id, record);
  // The last incoming record for an id wins.
  const latest = new Map<string, Evidence>();
  for (const record of incoming) latest.set(record.id, record);

  const added: string[] = [];
  const changed: string[] = [];
  for (const [id, next] of latest) {
    const previous = byId.get(id);
    if (previous === undefined) {
      byId.set(id, next);
      added.push(id);
    } else if (previous.contentHash !== next.contentHash) {
      byId.set(id, {
        id: previous.id,
        source: previous.source,
        authority: next.authority,
        itemKey: previous.itemKey,
        url: next.url,
        title: next.title,
        publishedAt: next.publishedAt,
        firstSeen: previous.firstSeen,
        match: next.match,
        excerpt: next.excerpt,
        contentHash: next.contentHash,
      });
      changed.push(id);
    }
  }

  const ids = [...byId.keys()].sort(byCodeUnit);
  return {
    evidence: ids.flatMap((id) => {
      const record = byId.get(id);
      return record === undefined ? [] : [record];
    }),
    added: added.sort(byCodeUnit),
    changed: changed.sort(byCodeUnit),
  };
};

// ---------------------------------------------------------------------------------------
// The evidence file
// ---------------------------------------------------------------------------------------

const FILE_VERSION = 1;
const FILE_KEYS: ReadonlyArray<string> = ['evidence', 'version'];
const RECORD_KEYS: ReadonlyArray<string> = [
  'authority',
  'content_hash',
  'excerpt',
  'first_seen',
  'id',
  'item_key',
  'match',
  'published_at',
  'source',
  'title',
  'url',
];

/** The form of an evidence id. */
export const EVIDENCE_ID_SHAPE = /^ev-[0-9a-f]{24}$/;
const HASH_SHAPE = /^[0-9a-f]{64}$/;

/** The canonical text of the evidence file. */
export const encodeEvidenceFile = (evidence: ReadonlyArray<Evidence>): string =>
  encodeCanonical({
    evidence: [...evidence]
      .sort((a, b) => byCodeUnit(a.id, b.id))
      .map((record) => ({
        authority: record.authority,
        content_hash: record.contentHash,
        excerpt: record.excerpt,
        first_seen: record.firstSeen,
        id: record.id,
        item_key: record.itemKey,
        match: record.match,
        published_at: record.publishedAt,
        source: record.source,
        title: record.title,
        url: record.url,
      })),
    version: FILE_VERSION,
  });

export type StateIssues = Issues<StateIssueCode>;

export const toStateError = (issues: StateIssues): StateError => ({
  _tag: 'StateError',
  issues: issues.sorted(),
});

/** The error for input that is not an object, and for input that makes decoding fail. */
export const notAnObject = (): StateError => ({
  _tag: 'StateError',
  issues: [{ path: '', code: 'wrong_type' }],
});

/** A field that is null or a string passing `isValid`; `ok` is false after recording one issue. */
export const nullableString = (
  value: unknown,
  path: string,
  isValid: (text: string) => boolean,
  issues: StateIssues,
): { readonly ok: boolean; readonly value: string | null } => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (value === null) return { ok: true, value: null };
  else if (typeof value !== 'string') issues.add(path, 'wrong_type');
  else if (!isValid(value)) issues.add(path, 'invalid_value');
  else return { ok: true, value };
  return { ok: false, value: null };
};

/** A required string passing `isValid`, or undefined after recording one issue. */
export const checkedString = (
  value: unknown,
  path: string,
  isValid: (text: string) => boolean,
  issues: StateIssues,
): string | undefined => {
  const text = requiredString(value, path, issues);
  if (text === undefined) return undefined;
  if (isValid(text)) return text;
  issues.add(path, 'invalid_value');
  return undefined;
};

const decodeRecord = (
  raw: unknown,
  path: string,
  seenIds: Set<string>,
  issues: StateIssues,
): Evidence | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  const field = (key: string): unknown => own(raw, key);
  const local: StateIssues = new Issues();

  if (hasUnknownKey(raw, RECORD_KEYS)) local.add(at(UNKNOWN), 'unknown_key');

  let id = checkedString(field('id'), at('id'), (text) => EVIDENCE_ID_SHAPE.test(text), local);
  if (id !== undefined) {
    if (seenIds.has(id)) {
      local.add(at('id'), 'duplicate_id');
      id = undefined;
    } else {
      seenIds.add(id);
    }
  }

  const sourceText = checkedString(
    field('source'),
    at('source'),
    (text) => sourceIdOf(text) !== null,
    local,
  );
  const source = sourceText === undefined ? null : sourceIdOf(sourceText);
  const authority = oneOf(field('authority'), AUTHORITIES, at('authority'), local);
  const match = oneOf(field('match'), MATCHES, at('match'), local);
  const itemKey = checkedString(field('item_key'), at('item_key'), isUsableKey, local);
  const url = nullableString(field('url'), at('url'), isStorableUrl, local);
  const title = requiredString(field('title'), at('title'), local);
  const excerpt = requiredString(field('excerpt'), at('excerpt'), local);
  const publishedAt = nullableString(
    field('published_at'),
    at('published_at'),
    isStoredInstant,
    local,
  );
  const firstSeen = checkedString(field('first_seen'), at('first_seen'), isRealDate, local);
  const contentHash = checkedString(
    field('content_hash'),
    at('content_hash'),
    (text) => HASH_SHAPE.test(text),
    local,
  );

  for (const issue of local.sorted()) issues.add(issue.path, issue.code);
  if (
    !local.isEmpty ||
    id === undefined ||
    source === null ||
    authority === undefined ||
    match === undefined ||
    itemKey === undefined ||
    !url.ok ||
    title === undefined ||
    excerpt === undefined ||
    !publishedAt.ok ||
    firstSeen === undefined ||
    contentHash === undefined
  ) {
    return undefined;
  }
  return {
    id,
    source,
    authority,
    itemKey,
    url: url.value,
    title,
    publishedAt: publishedAt.value,
    firstSeen,
    match,
    excerpt,
    contentHash,
  };
};

const decodeFile = (input: unknown): Result.Result<ReadonlyArray<Evidence>, StateError> => {
  if (!isRecord(input)) return Result.fail(notAnObject());
  const issues: StateIssues = new Issues();
  if (hasUnknownKey(input, FILE_KEYS)) issues.add(UNKNOWN, 'unknown_key');
  checkVersion(own(input, 'version'), 'version', FILE_VERSION, issues);

  const list = requiredArray(own(input, 'evidence'), 'evidence', issues);
  const evidence: Evidence[] = [];
  if (list !== undefined) {
    const seenIds = new Set<string>();
    // An indexed loop, so that a hole is visited and reported as wrong_type.
    for (let index = 0; index < list.length; index++) {
      const record = decodeRecord(list[index], `evidence[${String(index)}]`, seenIds, issues);
      if (record !== undefined) evidence.push(record);
    }
  }

  if (!issues.isEmpty) return Result.fail(toStateError(issues));
  return Result.succeed(evidence);
};

/** Decodes the parsed JSON of the evidence file. Never throws. */
export const decodeEvidenceFile = (
  input: unknown,
): Result.Result<ReadonlyArray<Evidence>, StateError> => {
  try {
    return decodeFile(input);
  } catch {
    // Not the output of JSON.parse (a revoked proxy, a throwing getter). The thrown value
    // may hold input text, so nothing from it is kept.
    return Result.fail(notAnObject());
  }
};
