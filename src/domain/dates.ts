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
