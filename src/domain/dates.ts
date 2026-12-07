// Calendar dates (docs/decisions/0004; used by 0001 and 0003).
//
// Pure: no IO, no clock, no environment access. The instant is always passed in.

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** The number of days in a month of a year; `month` counts from 1. */
const daysInMonth = (year: number, month: number): number =>
  month === 2 ? (isLeapYear(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;

/** True for a real calendar date written 'YYYY-MM-DD'. */
export const isRealDate = (value: string): boolean => {
  const match = DATE_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
};

const MONTH_PATTERN = /^(\d{4})-(\d{2})$/;

/** True for a real month written 'YYYY-MM' (docs/decisions/0017). */
export const isRealMonth = (value: string): boolean => {
  const match = MONTH_PATTERN.exec(value);
  if (match === null) return false;
  const month = Number(match[2]);
  return month >= 1 && month <= 12;
};

const LOCAL_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** True for a time of day written 'HH:mm', from '00:00' to '23:59' (docs/decisions/0017). */
export const isLocalTime = (value: string): boolean => LOCAL_TIME_PATTERN.test(value);

/**
 * Each '/'-separated part of a zone name starts with an ASCII capital and holds only ASCII
 * letters, digits, '_', '-' and '+', as every name of the IANA time zone database does. This
 * refuses offsets ('+05:00'), names in lower case and free text before the platform is asked.
 */
const ZONE_NAME_SHAPE = /^[A-Z][A-Za-z0-9_+-]*(?:\/[A-Z][A-Za-z0-9_+-]*)*$/;
/**
 * One word of an alias, split at '/', '_', '-' and '+': digits, a capital and lower-case
 * letters, two or three capitals (UTC, GMT, US), or a lower-case particle (Port-au-Prince).
 */
const ALIAS_WORD = /^(?:\d+|[A-Z][a-z]*|[A-Z]{2,3}|au|es|of)$/;
/** The longest database name has 32 characters; anything much longer is not asked about. */
const MAX_ZONE_NAME_LENGTH = 64;

/** The platform's own spelling of a zone name, or null when it does not know the zone. */
const platformZone = (name: string): string | null => {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    // An unknown zone. The runtime's message is discarded, since it repeats the name.
    return null;
  }
};

/**
 * True for a name of the IANA time zone database, written as the database writes it
 * (docs/decisions/0017). The platform's time zone data decides whether the zone exists. The
 * platform matches names without regard to case and accepts offsets, so neither counts on
 * its own: a name the platform writes the same way is accepted as it is; an alias (a name the
 * platform writes as another zone, such as 'Etc/UTC' for 'UTC') must not be another letter
 * case of that zone's name, and each of its words must have the shape of ALIAS_WORD.
 */
export const isIanaZone = (name: string): boolean => {
  if (name.length > MAX_ZONE_NAME_LENGTH || !ZONE_NAME_SHAPE.test(name)) return false;
  const spelled = platformZone(name);
  if (spelled === null || !ZONE_NAME_SHAPE.test(spelled)) return false;
  if (spelled === name) return true;
  if (spelled.toLowerCase() === name.toLowerCase()) return false;
  return name.split(/[/_+-]/).every((word) => ALIAS_WORD.test(word));
};

const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * True for a UTC instant written exactly 'YYYY-MM-DDTHH:MM:SS.sssZ' that exists: the text is
 * what `toISOString` gives for the instant it names (docs/decisions/0009).
 */
export const isUtcInstant = (value: string): boolean => {
  if (!INSTANT_PATTERN.test(value)) return false;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toISOString() === value;
};

/** The instant written as 'YYYY-MM-DDTHH:MM:SS.sssZ', or null when it cannot be written so. */
export const utcInstantText = (millis: number): string | null => {
  if (!Number.isFinite(millis)) return null;
  const date = new Date(millis);
  if (Number.isNaN(date.getTime())) return null;
  const text = date.toISOString();
  return isUtcInstant(text) ? text : null;
};

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (timeZone: string): Intl.DateTimeFormat => {
  const cached = dateFormatters.get(timeZone);
  if (cached !== undefined) return cached;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  dateFormatters.set(timeZone, formatter);
  return formatter;
};

/** The calendar date of an instant in an IANA time zone, as 'YYYY-MM-DD'. Null when it cannot be computed. */
export const localDate = (millis: number, timeZone: string): string | null => {
  if (!Number.isFinite(millis)) return null;
  try {
    const parts = formatterFor(timeZone).formatToParts(millis);
    const part = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((p) => p.type === type)?.value ?? '';
    const year = part('year').padStart(4, '0');
    const date = `${year}-${part('month')}-${part('day')}`;
    return DATE_PATTERN.test(date) ? date : null;
  } catch {
    // An unusable zone, or an instant outside the Date range: the date is unknown. The
    // runtime's message is discarded, since it may repeat the zone.
    return null;
  }
};
