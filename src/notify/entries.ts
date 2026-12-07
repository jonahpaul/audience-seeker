// The parts the dashboard and the digest share (docs/decisions/0005; contracts C24, and the
// rendering parts of C02 and C12): record entries, source health lines, their order, and
// calendar arithmetic.
//
// Pure: no IO, no clock, no environment access.
//
// Every field is checked again here, whatever its type says, because the stored state is
// only as good as the code that wrote it. A field that fails its check is shown as the plain
// word `unknown`. Fetched text goes out only through `codeSpan`, addresses only through
// `linkDestination`, and everything else written is fixed text or a checked value.
import { AUTHORITIES, sourceIdOf } from '../domain/decoding.js';
import { isRealDate } from '../domain/dates.js';
import type { SourceHealth } from '../domain/health.js';
import type { Evidence } from '../domain/records.js';
import { codeSpan, linkDestination } from './markdown.js';

export const UNKNOWN = 'unknown';

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const stringOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The value when it is a real date written 'YYYY-MM-DD', else null. */
export const checkedDate = (value: unknown): string | null => {
  const text = stringOf(value);
  return text !== null && isRealDate(text) ? text : null;
};

const STORED_INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{3}Z$/;

/** The value when it is a stored instant, 'YYYY-MM-DDTHH:mm:ss.sssZ' naming a real instant, else null. */
const checkedInstant = (value: unknown): string | null => {
  const text = stringOf(value);
  if (text === null) return null;
  const m = STORED_INSTANT.exec(text);
  if (m === null) return null;
  const [, date, hour, minute, second] = m;
  if (date === undefined || !isRealDate(date)) return null;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  return text;
};

/** Days from 1970-01-01 to a date already checked by `checkedDate`. */
export const dayNumber = (date: string): number => {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const shiftedMonth = (month + 9) % 12; // March is 0
  const dayOfYear = Math.floor((153 * shiftedMonth + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
};

/** A checked date, or the plain word `unknown`. */
export const dateLabel = (value: unknown): string => checkedDate(value) ?? UNKNOWN;

/** Fetched text as a code span, or `unknown` when it is not text or nothing is left of it. */
const textLabel = (value: unknown): string => {
  const text = stringOf(value);
  return text === null ? UNKNOWN : codeSpan(text);
};

/** A source id as a code span, or `unknown` when it does not have the id shape. */
const sourceLabel = (value: unknown): string => {
  const text = stringOf(value);
  return text !== null && sourceIdOf(text) !== null ? codeSpan(text) : UNKNOWN;
};

const authorityLabel = (value: unknown): string => {
  const text = stringOf(value);
  return AUTHORITIES.find((authority) => authority === text) ?? UNKNOWN;
};

const MATCH_LABELS: ReadonlyMap<string, string> = new Map([
  ['name', 'name'],
  ['role_title', 'role title'],
  ['keyword', 'keyword'], // docs/decisions/0014
]);

const matchLabel = (value: unknown): string => MATCH_LABELS.get(stringOf(value) ?? '') ?? UNKNOWN;

/** 'published YYYY-MM-DD HH:mm UTC', cut to the minute, or 'published unknown' (C02). */
const publishedLabel = (instant: string | null): string =>
  instant === null
    ? `published ${UNKNOWN}`
    : `published ${instant.slice(0, 10)} ${instant.slice(11, 16)} UTC`;

const linkLabel = (value: unknown): string => {
  const text = stringOf(value);
  const destination = text === null ? null : linkDestination(text);
  return destination === null ? 'no link' : `[source](${destination})`;
};

/** A record with its checked sort keys and its rendered entry. */
export interface Entry {
  readonly firstSeen: string | null;
  readonly publishedAt: string | null;
  readonly id: string;
  readonly text: string;
}

export const entryOf = (record: Evidence): Entry => {
  const firstSeen = checkedDate(record.firstSeen);
  const publishedAt = checkedInstant(record.publishedAt);
  const head = [
    `- **First seen ${firstSeen ?? UNKNOWN}**`,
    publishedLabel(publishedAt),
    authorityLabel(record.authority),
    matchLabel(record.match),
    sourceLabel(record.source),
    linkLabel(record.url),
  ].join(' · ');
  return {
    firstSeen,
    publishedAt,
    id: stringOf(record.id) ?? '',
    text: [
      head,
      `  - Title: ${textLabel(record.title)}`,
      `  - Excerpt: ${textLabel(record.excerpt)}`,
    ].join('\n'),
  };
};

/** Known values first, newest first; unknown last. */
const newestFirst = (a: string | null, b: string | null): number => {
  if (a === null || b === null) return (a === null ? 1 : 0) - (b === null ? 1 : 0);
  return byCodeUnit(b, a);
};

/**
 * `firstSeen` newest first, then `publishedAt` newest first with unknown last, then `id`
 * ascending. The rendered entry breaks any tie left, so the input order never shows.
 */
export const sortEntries = (entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> =>
  [...entries].sort(
    (a, b) =>
      newestFirst(a.firstSeen, b.firstSeen) ||
      newestFirst(a.publishedAt, b.publishedAt) ||
      byCodeUnit(a.id, b.id) ||
      byCodeUnit(a.text, b.text),
  );

const STATE_LABELS: ReadonlyMap<string, string> = new Map([
  ['failing', 'failing'],
  ['format_changed', 'format changed'],
]);

export const isOk = (entry: SourceHealth): boolean => stringOf(entry.state) === 'ok';

/** The health lines of sources that are not ok, sorted by source id. */
export const healthLines = (health: ReadonlyArray<SourceHealth>): ReadonlyArray<string> =>
  health
    .filter((entry) => !isOk(entry))
    .map((entry) => ({
      source: stringOf(entry.source) ?? '',
      text: `- ${sourceLabel(entry.source)}: ${STATE_LABELS.get(stringOf(entry.state) ?? '') ?? UNKNOWN} since ${dateLabel(entry.since)}`,
    }))
    .sort((a, b) => byCodeUnit(a.source, b.source) || byCodeUnit(a.text, b.text))
    .map((line) => line.text);

/** The blocks of a file joined by one blank line, ending with one line feed. */
export const joinBlocks = (blocks: ReadonlyArray<string>): string => `${blocks.join('\n\n')}\n`;
