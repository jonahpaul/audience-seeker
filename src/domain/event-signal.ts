// Reading an event signal from an entry (docs/decisions/0018; contracts C02, C10 and C12,
// with C13 for determinism).
//
// Pure: no IO, no clock, no environment access. The run's instant and the configured zone are
// passed in; the zone database is the platform's. Fetched text is only read: nothing in it is
// interpreted as anything but words to compare.
//
// The date library (chrono-node, English entry point only, strict reader) only proposes
// full days written with a month name ("December 14", "Saturday, Dec. 14, 2026"). It is given
// one sentence at a time, at most 20,000 characters after cleaning, from the first 20,000
// characters of the text, always with the reference instant and the configured zone's offset
// at that instant, so it never falls back to the system clock or zone. Its proposals are not
// passed through (decision 0018, "Added after the review"): one counts only when its month is
// written as a capitalized name, its day is certain and a year it reports is written with four
// digits. A year it did not read is chosen here from the reference day. Numeric dates, months
// without a day, relative days and every time are read here, never taken from the library.
//
// Everything outside the library (sentences, words, numbers, times, places, wording, access,
// attribution, notices, hosts) is a single pass or a bounded look around a position, so the
// work is linear in the length that is read.
import { strict as strictReader, type ParsedResult } from 'chrono-node/en';

import { isIanaZone, isRealDate, localDate } from './dates.js';
import type { AccessClass, EventFacts, RegistrationState } from './events.js';
import { cutText, isStorableUrl, readInstant, type FeedItem } from './records.js';
import { cleanText } from './text.js';

export type Wording = 'plain' | 'hedged' | 'hypothetical';

export interface EventSignal {
  readonly facts: EventFacts;
  readonly wording: Wording;
  readonly attributed: boolean; // the entry says the organizer announced it
  readonly notice: 'cancelled' | 'postponed' | null;
}

/** A place the owner has configured. Private configuration; decoded by a later item. */
export interface Place {
  readonly city: string; // the name that is stored
  readonly aliases: ReadonlyArray<string>; // other spellings of the city
  readonly venues: ReadonlyArray<string>; // venue names in that city
  readonly timeZone: string; // IANA name
}

export interface SignalContext {
  readonly now: number; // the run's start instant, in milliseconds
  readonly timeZone: string; // the configured zone, used to read "today" and bare dates
  readonly windowDays: number; // how far ahead of the run's day a date may lie, 1 to 730
  readonly places: ReadonlyArray<Place>;
  readonly firstParty: boolean; // the source speaks for the subject, the office or the organizer
  readonly sourceUrl: string | null; // the source's own address
  readonly ticketHosts: ReadonlyArray<string>; // hosts of ticket sellers and registration services
  readonly videoHosts: ReadonlyArray<string>; // hosts of video services
  readonly entriesAreEvents: boolean; // the source is a listing of occasions
}

// ---------------------------------------------------------------------------------------
// Fixed word lists (rules 2, 6, 8, 9 and 11). Lower case; matched as whole words without
// regard to letter case. They name no person, place or organization.
// ---------------------------------------------------------------------------------------

const OCCASION_WORDS: ReadonlyArray<string> = [
  'ceremony',
  'induction',
  'reception',
  'luncheon',
  'dinner',
  'gala',
  'rally',
  'town hall',
  'summit',
  'conference',
  'forum',
  'panel',
  'keynote',
  'lecture',
  'commencement',
  'signing',
  'book tour',
  'livestream',
  'taping',
  'premiere',
  'fundraiser',
  'parade',
  'memorial',
  'dedication',
  'unveiling',
  'will speak',
  'will host',
  'will join',
  'will attend',
  'will deliver',
  'will headline',
  'will appear',
  'will induct',
  'to speak',
  'to host',
  'to headline',
  'in conversation with',
  'special guest',
];

/**
 * Words for an occasion that count in a title only (decision 0024, rule 1 and "Added after the
 * review"): the wording of headlines, which in running text are everyday words. A text sentence
 * needs a word of OCCASION_WORDS. Present and past forms ("announces", "signed") are not here:
 * they report something done. Each entry is [phrase, the words after it that make it another
 * verb]: "to sign up" and "to hold off" are not "to sign" and "to hold".
 */
const TITLE_OCCASION_WORDS: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ['announcement', []],
  ['press conference', []],
  ['news conference', []],
  ['media briefing', []],
  ['briefing', []],
  ['media availability', []],
  ['to announce', []],
  ['to sign', ['up', 'on', 'off']],
  ['to deliver', ['on']],
  ['to discuss', []],
  ['to hold', ['off', 'on', 'out', 'up']],
  ['to join', []],
  ['to attend', []],
  ['to appear', ['to']],
  ['to visit', []],
  ['to tour', []],
  ['will announce', []],
  ['will sign', ['up', 'on', 'off']],
  ['will discuss', []],
  ['will hold', ['off', 'on', 'out', 'up']],
  ['will visit', []],
  ['will tour', []],
];

/**
 * Day labels at the very start of a cleaned title (decision 0024, rule 3), in capitals and
 * followed by a colon, with the days after publication each names. Matched case-sensitively;
 * any other label ("THIS WEEK:") is ordinary text.
 */
const DAY_LABELS: ReadonlyArray<readonly [string, number]> = [
  ['TOMORROW:', 1],
  ['TONIGHT:', 0],
  ['TODAY:', 0],
];

const HYPOTHETICAL: ReadonlyArray<string> = [
  'would',
  'could',
  'if he',
  'if she',
  'if they',
  'should he',
  'should she',
  'rumored',
  'speculation',
  'potential visit',
];

const HEDGED: ReadonlyArray<string> = [
  'invited',
  'expected to',
  'may appear',
  'may attend',
  'may speak',
  'has been asked',
  'requested',
  'tentative',
  'tentatively',
  'possibly',
];

/** Access classes in the order of precedence of rule 9. */
const ACCESS: ReadonlyArray<readonly [AccessClass, ReadonlyArray<string>]> = [
  ['press_only', ['press only', 'credentialed media', 'media only']],
  ['livestream_only', ['livestream only', 'virtual event', 'online only', 'webinar']],
  ['ticketed', ['tickets', 'ticketed', 'sold out']],
  ['registration_required', ['rsvp', 'register', 'registration']],
  ['open_in_person', ['open to the public', 'free and open']],
];

/** Registration states in the order of precedence of rule 9. */
const STATES: ReadonlyArray<readonly [RegistrationState, ReadonlyArray<string>]> = [
  ['sold_out', ['sold out']],
  ['closed', ['registration closed', 'registration has closed']],
  ['open', ['tickets available', 'tickets on sale', 'register now', 'rsvp now']],
];

const ATTRIBUTION: ReadonlyArray<string> = [
  'announced',
  'organizers said',
  'according to organizers',
  'said in a statement',
  'in a news release',
  'in a press release',
];

const CANCELLED: ReadonlyArray<string> = ['cancelled', 'canceled', 'called off'];
const POSTPONED: ReadonlyArray<string> = ['postponed', 'rescheduled'];

/** United States zone abbreviations after a time (rule 6). Matched in capitals only. */
const ZONE_OF_ABBREVIATION: ReadonlyMap<string, string> = new Map([
  ['PT', 'America/Los_Angeles'],
  ['PST', 'America/Los_Angeles'],
  ['PDT', 'America/Los_Angeles'],
  ['MT', 'America/Denver'],
  ['MST', 'America/Denver'],
  ['MDT', 'America/Denver'],
  ['CT', 'America/Chicago'],
  ['CST', 'America/Chicago'],
  ['CDT', 'America/Chicago'],
  ['ET', 'America/New_York'],
  ['EST', 'America/New_York'],
  ['EDT', 'America/New_York'],
]);

/** Month names and their abbreviations, as numbers from 1. */
const MONTHS: ReadonlyMap<string, number> = new Map([
  ['january', 1],
  ['february', 2],
  ['march', 3],
  ['april', 4],
  ['may', 5],
  ['june', 6],
  ['july', 7],
  ['august', 8],
  ['september', 9],
  ['october', 10],
  ['november', 11],
  ['december', 12],
  ['jan', 1],
  ['feb', 2],
  ['mar', 3],
  ['apr', 4],
  ['jun', 6],
  ['jul', 7],
  ['aug', 8],
  ['sep', 9],
  ['sept', 9],
  ['oct', 10],
  ['nov', 11],
  ['dec', 12],
]);

/** Abbreviations whose full stop ends no sentence ("Dec. 14"). "May" is a full name. */
const STOP_ABBREVIATIONS: ReadonlySet<string> = new Set([
  'jan',
  'feb',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
]);
const MAX_STOP_ABBREVIATION_LENGTH = 4;

const WEEKDAYS: ReadonlyMap<string, number> = new Map([
  ['sunday', 0],
  ['monday', 1],
  ['tuesday', 2],
  ['wednesday', 3],
  ['thursday', 4],
  ['friday', 5],
  ['saturday', 6],
]);

// ---------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------

/** Only this many characters of the text, as given, are read (rule 13). */
const MAX_READ_CHARACTERS = 20_000;
const MAX_TITLE_CODE_POINTS = 300;
const MAX_PLACE_CODE_POINTS = 200;
const UNTITLED = 'untitled';
const MIN_WINDOW_DAYS = 1;
const MAX_WINDOW_DAYS = 730;
/** A date without a year is looked for this many years ahead (29 February is 8 at most). */
const YEARS_AHEAD = 8;
const DAY_MS = 86_400_000;
/** The library marks a result it computed from the reference instant with this tag. */
const RELATIVE_TAG = 'result/relativeDate';

// ---------------------------------------------------------------------------------------
// Characters and whole words
// ---------------------------------------------------------------------------------------

const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u;
const LETTER = /\p{L}/u;
const UPPER_CASE = /\p{Lu}/u;
const WHITE_SPACE = /\p{White_Space}/u;

const charAt = (text: string, index: number): string | undefined => {
  const cp = text.codePointAt(index);
  return cp === undefined ? undefined : String.fromCodePoint(cp);
};

const charBefore = (text: string, index: number): string | undefined => {
  if (index <= 0) return undefined;
  const low = text.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index);
  }
  return text[index - 1];
};

const isWordCharacter = (char: string | undefined): boolean =>
  char !== undefined && WORD_CHARACTER.test(char);

/**
 * True when the lower-case text holds the lower-case phrase as whole words: no letter, digit
 * or mark on either side. Each occurrence is checked once, so the work is bounded by the
 * text's length times the phrase's.
 */
const hasPhrase = (lower: string, phrase: string): boolean => {
  if (phrase === '') return false;
  let from = 0;
  for (;;) {
    const at = lower.indexOf(phrase, from);
    if (at === -1) return false;
    const end = at + phrase.length;
    if (!isWordCharacter(charBefore(lower, at)) && !isWordCharacter(charAt(lower, end))) {
      return true;
    }
    from = at + 1;
  }
};

/** True when one of the words starts at `index` after a space or a hyphen, as a whole word. */
const wordFollows = (lower: string, index: number, words: ReadonlyArray<string>): boolean => {
  if (lower[index] !== ' ' && lower[index] !== '-') return false;
  return words.some(
    (word) =>
      lower.startsWith(word, index + 1) && !isWordCharacter(charAt(lower, index + 1 + word.length)),
  );
};

/**
 * True when the lower-case text holds the lower-case phrase as whole words, at least once not
 * followed directly by one of `particles` ("to sign" but not "to sign up"). Each occurrence is
 * checked once, with a bounded look after it.
 */
const hasVerb = (lower: string, phrase: string, particles: ReadonlyArray<string>): boolean => {
  let from = 0;
  for (;;) {
    const at = lower.indexOf(phrase, from);
    if (at === -1) return false;
    const end = at + phrase.length;
    if (
      !isWordCharacter(charBefore(lower, at)) &&
      !isWordCharacter(charAt(lower, end)) &&
      !wordFollows(lower, end, particles)
    ) {
      return true;
    }
    from = at + 1;
  }
};

const hasAny = (scope: ReadonlyArray<string>, phrases: ReadonlyArray<string>): boolean =>
  phrases.some((phrase) => scope.some((lower) => hasPhrase(lower, phrase)));

// ---------------------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------------------

const isLineBreak = (code: number): boolean =>
  code === 0x0a ||
  code === 0x0b ||
  code === 0x0c ||
  code === 0x0d ||
  code === 0x85 ||
  code === 0x2028 ||
  code === 0x2029;

/** True when the full stop at `index` ends "a.m.", "p.m." or a month abbreviation. */
const endsAbbreviation = (text: string, index: number): boolean => {
  const meridiem = text.slice(Math.max(0, index - 3), index).toLowerCase();
  if (
    (meridiem === 'a.m' || meridiem === 'p.m') &&
    !LETTER.test(charBefore(text, index - 3) ?? '')
  ) {
    return true;
  }
  let start = index;
  while (start > 0 && index - start < MAX_STOP_ABBREVIATION_LENGTH + 1) {
    const char = text[start - 1] ?? '';
    if (!/[A-Za-z]/.test(char)) break;
    start--;
  }
  if (start === index || index - start > MAX_STOP_ABBREVIATION_LENGTH) return false;
  if (LETTER.test(charBefore(text, start) ?? '')) return false;
  return STOP_ABBREVIATIONS.has(text.slice(start, index).toLowerCase());
};

/**
 * The sentences of a text (settled with the note): a sentence ends at a line break, and at a
 * full stop, question mark or exclamation mark followed by white space and a capital letter.
 * A full stop that ends a month abbreviation, "a.m." or "p.m." ends nothing. Each character
 * is looked at a bounded number of times: a run of white space is scanned once after the one
 * mark that precedes it, and once by the main loop.
 */
const splitSentences = (text: string): ReadonlyArray<string> => {
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isLineBreak(code)) {
      sentences.push(text.slice(start, i));
      start = i + 1;
      continue;
    }
    if (code !== 0x2e && code !== 0x3f && code !== 0x21) continue;
    let j = i + 1;
    while (j < text.length && !isLineBreak(text.charCodeAt(j)) && WHITE_SPACE.test(text[j] ?? '')) {
      j++;
    }
    if (j === i + 1 || !UPPER_CASE.test(charAt(text, j) ?? '')) continue;
    if (code === 0x2e && endsAbbreviation(text, i)) continue;
    sentences.push(text.slice(start, i + 1));
    start = j;
    i = j - 1;
  }
  sentences.push(text.slice(start));
  return sentences;
};

interface Piece {
  readonly text: string; // cleaned
  readonly lower: string;
}

/** No piece handed to the library is longer than this after cleaning (rule 13). */
const MAX_PIECE_CHARACTERS = 20_000;

/** A cleaned piece cut to its limit, without leaving half of a surrogate pair at the end. */
const cutPiece = (text: string): string => {
  if (text.length <= MAX_PIECE_CHARACTERS) return text;
  const cut = text.slice(0, MAX_PIECE_CHARACTERS);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
};

const piecesOf = (raw: string): ReadonlyArray<Piece> =>
  splitSentences(raw)
    .map((sentence) => cutPiece(cleanText(sentence)))
    .filter((text) => text !== '')
    .map((text) => ({ text, lower: text.toLowerCase() }));

// ---------------------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------------------

const pad = (value: number, width: number): string => String(value).padStart(width, '0');

const toUtc = (day: string): number =>
  Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));

/** Pure calendar arithmetic on 'YYYY-MM-DD'; no clock is read. */
const addDays = (day: string, days: number): string =>
  new Date(toUtc(day) + days * DAY_MS).toISOString().slice(0, 10);

const weekdayOf = (day: string): number => new Date(toUtc(day)).getUTCDay();

const lastDayOfMonth = (month: string): string => {
  const next = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1);
  return new Date(next - DAY_MS).toISOString().slice(0, 10);
};

const isYear = (year: number): boolean => Number.isInteger(year) && year >= 1 && year <= 9999;

/** A day as written; without a year, the first such day on or after the reference day. */
const dayValue = (
  year: number | null,
  month: number,
  day: number,
  refDay: string,
): string | null => {
  if (year !== null) {
    if (!isYear(year)) return null;
    const value = `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
    return isRealDate(value) ? value : null;
  }
  const refYear = Number(refDay.slice(0, 4));
  for (let y = refYear; y <= refYear + YEARS_AHEAD && isYear(y); y++) {
    const value = `${pad(y, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
    if (isRealDate(value) && value >= refDay) return value;
  }
  return null;
};

/** A month as written; without a year, the first such month that ends on or after the reference day. */
const monthValue = (year: number | null, month: number, refDay: string): string | null => {
  if (month < 1 || month > 12 || !Number.isInteger(month)) return null;
  if (year !== null) return isYear(year) ? `${pad(year, 4)}-${pad(month, 2)}` : null;
  const refYear = Number(refDay.slice(0, 4));
  const value = `${pad(refYear, 4)}-${pad(month, 2)}`;
  if (value >= refDay.slice(0, 7)) return value;
  return isYear(refYear + 1) ? `${pad(refYear + 1, 4)}-${pad(month, 2)}` : null;
};

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * Minutes east of UTC in force in an IANA zone at an instant, from the platform's zone data.
 * The library takes a zone only as an offset or one of its own abbreviations, so the offset
 * is computed here. Null when the zone or the instant cannot be used.
 */
const zoneOffsetMinutes = (instant: number, timeZone: string): number | null => {
  try {
    let formatter = offsetFormatters.get(timeZone);
    if (formatter === undefined) {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        calendar: 'iso8601',
        numberingSystem: 'latn',
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
      offsetFormatters.set(timeZone, formatter);
    }
    const whole = Math.floor(instant / 1000) * 1000;
    const parts = formatter.formatToParts(whole);
    const part = (type: Intl.DateTimeFormatPartTypes): number =>
      Number(parts.find((p) => p.type === type)?.value);
    const wall = Date.UTC(
      part('year'),
      part('month') - 1,
      part('day'),
      part('hour'),
      part('minute'),
      part('second'),
    );
    const offset = Math.round((wall - whole) / 60_000);
    return Number.isFinite(offset) ? offset : null;
  } catch {
    // An unusable zone or instant. The runtime's message is discarded.
    return null;
  }
};

// ---------------------------------------------------------------------------------------
// Times (rule 6, narrowed after the review). Read here, never taken from the library: a
// time counts only with its own "a.m." or "p.m.", as "noon", or with a colon and an hour of
// 13 or more or a leading zero. A time given in another zone counts as no time.
// ---------------------------------------------------------------------------------------

interface TimeOfDay {
  readonly text: string; // 'HH:mm'
  readonly zone: string | null; // from one of rule 6's abbreviations after the time
}

/** A time written in a piece. `time` is null when it is written but does not count. */
interface TimeMention {
  readonly start: number;
  readonly time: TimeOfDay | null;
  // The time says its own half of the day ("7 pm"), or "at" or "from" stands directly before
  // it. Otherwise it counts only when it follows the chosen day directly ("December 14, 18:00").
  readonly anchored: boolean;
}

interface Clock {
  readonly end: number;
  readonly hour: number;
  readonly minute: number;
  readonly colon: boolean;
  readonly leadingZero: boolean;
  readonly meridiem: 'am' | 'pm' | null;
}

const isDigitAt = (text: string, index: number): boolean => {
  const code = text.charCodeAt(index);
  return code >= 0x30 && code <= 0x39;
};

const isUpperAsciiAt = (text: string, index: number): boolean => {
  const code = text.charCodeAt(index);
  return code >= 0x41 && code <= 0x5a;
};

/** Two digits at `index`, not followed by a third. */
const twoDigitsAt = (text: string, index: number): boolean =>
  isDigitAt(text, index) && isDigitAt(text, index + 1) && !isDigitAt(text, index + 2);

/** "am", "pm", "a.m." or "p.m." at `index`, after at most one space, as a whole word. */
const readMeridiem = (
  text: string,
  index: number,
): { readonly half: 'am' | 'pm'; readonly end: number } | null => {
  const at = text[index] === ' ' ? index + 1 : index;
  for (const form of ['a.m.', 'p.m.', 'a.m', 'p.m', 'am', 'pm']) {
    const end = at + form.length;
    if (text.slice(at, end).toLowerCase() !== form) continue;
    if (!form.endsWith('.') && isWordCharacter(charAt(text, end))) continue;
    return { half: form.startsWith('a') ? 'am' : 'pm', end };
  }
  return null;
};

/** The clock written at `start`: one or two digits, perhaps ':MM' (':SS'), perhaps a meridiem. */
const readClock = (text: string, start: number): Clock | null => {
  let i = start;
  while (i < text.length && i - start <= 2 && isDigitAt(text, i)) i++;
  const length = i - start;
  if (length === 0 || length > 2) return null;
  const hour = Number(text.slice(start, i));
  let minute = 0;
  let colon = false;
  if (text[i] === ':' && twoDigitsAt(text, i + 1)) {
    minute = Number(text.slice(i + 1, i + 3));
    colon = true;
    i += 3;
    if (text[i] === ':' && twoDigitsAt(text, i + 1)) i += 3;
  }
  const meridiem = readMeridiem(text, i);
  return {
    end: meridiem?.end ?? i,
    hour,
    minute,
    colon,
    leadingZero: length === 2 && text[start] === '0',
    meridiem: meridiem?.half ?? null,
  };
};

/** 'HH:mm' for a clock that says its own half of the day, or null. */
const clockText = (clock: Clock): string | null => {
  const { hour, minute } = clock;
  if (minute > 59) return null;
  if (clock.meridiem !== null) {
    if (hour < 1 || hour > 12) return null;
    return `${pad((hour % 12) + (clock.meridiem === 'pm' ? 12 : 0), 2)}:${pad(minute, 2)}`;
  }
  if (!clock.colon) return null;
  if ((hour >= 13 && hour <= 23) || (clock.leadingZero && hour <= 9)) {
    return `${pad(hour, 2)}:${pad(minute, 2)}`;
  }
  return null;
};

/**
 * The second clock of a range ("-2 pm", "–20:00", " to 9 pm"), or null. `hyphen` is true
 * when a hyphen-minus or a minus sign joins them, which may also be an offset. Bounded look.
 */
const rangeEnd = (
  text: string,
  index: number,
): { readonly end: number; readonly hyphen: boolean } | null => {
  let k = text[index] === ' ' ? index + 1 : index;
  const hyphen = text[k] === '-' || text[k] === '\u2212';
  if (hyphen || text[k] === '\u2013' || text[k] === '\u2014') k++;
  else if (k > index && text.startsWith('to ', k)) k += 2;
  else return null;
  if (text[k] === ' ') k++;
  if (!isDigitAt(text, k) || isDigitAt(text, k - 1)) return null;
  const clock = readClock(text, k);
  return clock !== null && (clock.colon || clock.meridiem !== null)
    ? { end: clock.end, hyphen }
    : null;
};

/** The end of an offset written against a time ("+01:00", "-0500", "+1"), or null. */
const offsetEnd = (text: string, index: number): number | null => {
  if (text[index] !== '+' && text[index] !== '-' && text[index] !== '−') return null;
  let k = index + 1;
  const digits = (): number => {
    const from = k;
    while (k < text.length && k - from < 2 && isDigitAt(text, k)) k++;
    return k - from;
  };
  if (digits() === 0) return null;
  if (text[k] === ':') {
    k++;
    if (digits() !== 2) return null;
  } else {
    digits();
  }
  return isDigitAt(text, k) ? null : k;
};

/**
 * Zone abbreviations that are not rule 6's. A time followed by one of them is given in
 * another zone. Rule 6's own abbreviations are matched first.
 */
const OTHER_ZONES: ReadonlySet<string> = new Set([
  'UTC',
  'GMT',
  'UT',
  'Z',
  'BST',
  'IST',
  'WET',
  'WEST',
  'CET',
  'CEST',
  'EET',
  'EEST',
  'MSK',
  'AST',
  'ADT',
  'NST',
  'NDT',
  'AKST',
  'AKDT',
  'HST',
  'HDT',
  'SST',
  'CHST',
  'JST',
  'KST',
  'HKT',
  'SGT',
  'PHT',
  'WIB',
  'AWST',
  'ACST',
  'ACDT',
  'AEST',
  'AEDT',
  'NZST',
  'NZDT',
  'SAST',
  'WAT',
  'CAT',
  'EAT',
  'ART',
  'BRT',
]);
const MAX_ZONE_WORD_LENGTH = 4;

interface ZoneRead {
  readonly end: number;
  readonly zone: string | null;
  readonly other: boolean; // the time is given in another zone
}

/** Zone names written out in words that stand alone ("7 p.m. Eastern"), in lower case. */
const ZONE_NAME_WORDS: ReadonlySet<string> = new Set(['eastern', 'central', 'mountain', 'pacific']);
/** How many words after a time are looked at for a zone written out in words. */
const MAX_ZONE_NAME_WORDS = 4;
const MAX_ZONE_NAME_WORD_LENGTH = 20;

/**
 * True when a zone written out in words starts at `index`, in any letter case: a run of words
 * that holds "time" ("Central European Time", "eastern time"), or that starts with "Eastern",
 * "Central", "Mountain" or "Pacific". Bounded look: at most four words of at most twenty
 * letters. A word such as "on time" after a time also drops it, which is the safe side.
 */
const zoneInWords = (text: string, index: number): boolean => {
  let k = index;
  const words: string[] = [];
  while (words.length < MAX_ZONE_NAME_WORDS && /[A-Za-z]/.test(text[k] ?? '')) {
    let end = k;
    while (end - k <= MAX_ZONE_NAME_WORD_LENGTH && /[A-Za-z]/.test(text[end] ?? '')) end++;
    if (end - k > MAX_ZONE_NAME_WORD_LENGTH || isWordCharacter(charAt(text, end))) break;
    words.push(text.slice(k, end).toLowerCase());
    if (text[end] !== ' ') break;
    k = end + 1;
  }
  const [first] = words;
  return words.includes('time') || (first !== undefined && ZONE_NAME_WORDS.has(first));
};

/**
 * What follows a time: an offset or "Z" (against the time or after a space), one of rule 6's
 * abbreviations, another zone's abbreviation, or a zone written out in words. Bounded look.
 */
const readZone = (text: string, index: number): ZoneRead => {
  const none: ZoneRead = { end: index, zone: null, other: false };
  for (const at of text[index] === ' ' ? [index, index + 1] : [index]) {
    if (text[at] === 'Z' && !isWordCharacter(charAt(text, at + 1))) {
      return { end: at + 1, zone: null, other: true };
    }
    const offset = offsetEnd(text, at);
    if (offset !== null) return { end: offset, zone: null, other: true };
  }
  // A zone in words may follow a space, a comma or an opening parenthesis.
  let words = index;
  if (text[words] === ',') words++;
  if (text[words] === ' ') words++;
  if (text[words] === '(') words++;
  if (words > index && zoneInWords(text, words)) return { end: index, zone: null, other: true };
  if (text[index] !== ' ') return none;
  let start = index + 1;
  const open = text[start] === '(';
  if (open) start++;
  let end = start;
  while (end < text.length && end - start <= MAX_ZONE_WORD_LENGTH && isUpperAsciiAt(text, end)) {
    end++;
  }
  if (end === start || end - start > MAX_ZONE_WORD_LENGTH) return none;
  if (isWordCharacter(charAt(text, end))) return none;
  const word = text.slice(start, end);
  const after = open && text[end] === ')' ? end + 1 : end;
  const zone = ZONE_OF_ABBREVIATION.get(word);
  if (zone !== undefined) return { end: after, zone, other: false };
  if (OTHER_ZONES.has(word)) return { end: offsetEnd(text, end) ?? after, zone: null, other: true };
  return none;
};

/** True when "at" or "from" stands directly before `index`, after one space. Bounded look. */
const followsAtOrFrom = (text: string, index: number): boolean => {
  if (text[index - 1] !== ' ') return false;
  for (const word of ['at', 'from']) {
    const start = index - 1 - word.length;
    if (start < 0 || text.slice(start, index - 1).toLowerCase() !== word) continue;
    if (!isWordCharacter(charBefore(text, start))) return true;
  }
  return false;
};

/**
 * The times written in a piece, in order. One pass: each run of digits or letters is looked
 * at once, with a bounded look after it.
 */
const scanTimes = (text: string): ReadonlyArray<TimeMention> => {
  const found: TimeMention[] = [];
  let i = 0;
  while (i < text.length) {
    if (isDigitAt(text, i)) {
      let runEnd = i;
      while (runEnd < text.length && isDigitAt(text, runEnd)) runEnd++;
      const before = text[i - 1];
      // A number after ':', '.', ',' or '/' is part of something else ("$12.14", "24/7").
      const clock =
        before === ':' || before === '.' || before === ',' || before === '/'
          ? null
          : readClock(text, i);
      if (clock !== null) {
        // A range gives its first time, which must say its own half of the day ("10-2 pm").
        // After a time without a.m. or p.m., a hyphen and a clock may be a range or an offset
        // ("19:00-05:00"): the time is unknown.
        const range = rangeEnd(text, clock.end);
        const end = range?.end ?? clock.end;
        const ambiguous = range !== null && range.hyphen && clock.meridiem === null;
        const zone = readZone(text, end);
        if (clock.colon || clock.meridiem !== null || range !== null) {
          const written = zone.other || ambiguous ? null : clockText(clock);
          found.push({
            start: i,
            time: written === null ? null : { text: written, zone: zone.zone },
            anchored: clock.meridiem !== null || followsAtOrFrom(text, i),
          });
          i = Math.max(zone.end, end, runEnd);
          continue;
        }
      }
      i = runEnd;
      continue;
    }
    if (LETTER.test(text[i] ?? '')) {
      let end = i;
      while (end < text.length && LETTER.test(text[end] ?? '')) end++;
      if (end - i === 'noon'.length && text.slice(i, end).toLowerCase() === 'noon') {
        const zone = readZone(text, end);
        found.push({
          start: i,
          time: zone.other ? null : { text: '12:00', zone: zone.zone },
          anchored: followsAtOrFrom(text, i),
        });
        end = zone.end;
      }
      i = end;
      continue;
    }
    i++;
  }
  return found;
};

// ---------------------------------------------------------------------------------------
// Dates in one piece: the title or one sentence
// ---------------------------------------------------------------------------------------

/** A date read in a piece, already given its year, with the span it was read from. */
interface Reading {
  readonly value: string; // 'YYYY-MM-DD' or 'YYYY-MM'
  readonly start: number;
  readonly end: number;
}

interface ReadPiece {
  readonly piece: Piece;
  readonly written: ReadonlyArray<Reading>; // days and months as written
  readonly relative: ReadonlyArray<Reading>; // days relative to the publication day
  readonly relativeWords: number; // relative days named, whether read or not
  readonly dayWords: ReadonlyArray<Span>; // weekday names, relative day words, "12/13"
  readonly times: ReadonlyArray<TimeMention>;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

interface Reference {
  readonly refDay: string;
  readonly instant: number;
  readonly offset: number;
  readonly relative: boolean; // the publication instant is known
}

interface Token {
  readonly lower: string;
  readonly start: number;
  readonly end: number;
  readonly digits: boolean;
  readonly capital: boolean;
}

/** Runs of letters and runs of ASCII digits. A pattern of two plain runs: linear. */
const TOKEN = /\p{L}+|[0-9]+/gu;

const tokensOf = (text: string): ReadonlyArray<Token> =>
  Array.from(text.matchAll(TOKEN), (match) => ({
    lower: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
    digits: /^[0-9]/.test(match[0]),
    capital: UPPER_CASE.test(match[0].slice(0, 1)),
  }));

/** True when the text between two positions is exactly one of the given separators. */
const gapIs = (text: string, from: number, to: number, ...gaps: ReadonlyArray<string>): boolean =>
  gaps.some((gap) => to - from === gap.length && text.startsWith(gap, from));

/** A month name as the text writes it: with a capital letter ("DECEMBER", "December"). */
const monthOf = (token: Token): number | undefined =>
  token.capital ? MONTHS.get(token.lower) : undefined;

const isRelative = (result: ParsedResult): boolean => result.tags().has(RELATIVE_TAG);

/**
 * The library's proposals of a full day written with a month name. A proposal counts only
 * when its month is written as a capitalized name, its day is certain, and a year it reports
 * is written with four digits; a year it did not read is chosen from the reference day.
 */
const libraryReadings = (
  piece: Piece,
  tokens: ReadonlyArray<Token>,
  reference: Reference,
  written: Reading[],
): void => {
  // A piece without a capitalized month name can give the library nothing that counts.
  if (!tokens.some((token) => monthOf(token) !== undefined)) return;
  const results = strictReader.parse(piece.text, {
    instant: new Date(reference.instant),
    timezone: reference.offset,
  });
  for (const result of results) {
    if (isRelative(result)) continue;
    const start = result.start;
    if (!start.isCertain('month') || !start.isCertain('day')) continue;
    const month = start.get('month');
    const day = start.get('day');
    if (month === null || day === null) continue;
    const words = tokensOf(result.text);
    if (!words.some((word) => monthOf(word) === month)) continue;
    let year: number | null = null;
    if (start.isCertain('year')) {
      year = start.get('year');
      const fourDigits = (word: Token): boolean =>
        word.digits && word.end - word.start === 4 && Number(word.lower) === year;
      if (year === null || !words.some(fourDigits)) continue;
    }
    const end = result.index + result.text.length;
    // A short year after the day ("Dec. 14, '27") names a year this reader does not read.
    if (shortYearAt(piece.text, end)) continue;
    const value = dayValue(year, month, day, reference.refDay);
    if (value !== null) written.push({ value, start: result.index, end });
  }
};

/**
 * True when a short year starts at `index`: a comma or an apostrophe, then two digits that are
 * not a time (", 27", " '27", ", ’27"; not ", 18:00" or ", 10 am"). Bounded look.
 */
const shortYearAt = (text: string, index: number): boolean => {
  let k = index;
  const comma = text[k] === ',';
  if (comma) k++;
  if (text[k] === ' ') k++;
  const apostrophe = text[k] === "'" || text[k] === '\u2019' || text[k] === '\u2018';
  if (apostrophe) k++;
  if ((!comma && !apostrophe) || !twoDigitsAt(text, k)) return false;
  return text[k + 2] !== ':' && readMeridiem(text, k + 2) === null;
};

/** True when a numeric date is part of a longer run of numbers ("1.12/14/2026/5"). */
const numberAround = (text: string, start: number, end: number): boolean => {
  const before = text[start - 1];
  const after = text[end];
  return (
    before === '/' ||
    before === '.' ||
    before === '-' ||
    after === '/' ||
    ((after === '.' || after === '-') && isDigitAt(text, end + 1))
  );
};

/**
 * Numeric dates, read here and never taken from the library: month first with slashes and a
 * four-digit year ("12/14/2026"), or the ISO form ("2026-12-14"). Nothing is swapped.
 */
const numericReadings = (text: string, tokens: ReadonlyArray<Token>, written: Reading[]): void => {
  for (let i = 0; i + 2 < tokens.length; i++) {
    const [a, b, c] = [tokens[i], tokens[i + 1], tokens[i + 2]];
    if (a === undefined || b === undefined || c === undefined) continue;
    if (!a.digits || !b.digits || !c.digits || numberAround(text, a.start, c.end)) continue;
    const length = (token: Token): number => token.end - token.start;
    let parts: readonly [string, string, string] | null = null;
    if (
      length(a) <= 2 &&
      length(b) <= 2 &&
      length(c) === 4 &&
      gapIs(text, a.end, b.start, '/') &&
      gapIs(text, b.end, c.start, '/')
    ) {
      parts = [c.lower, a.lower, b.lower];
    } else if (
      length(a) === 4 &&
      length(b) === 2 &&
      length(c) === 2 &&
      gapIs(text, a.end, b.start, '-') &&
      gapIs(text, b.end, c.start, '-')
    ) {
      parts = [a.lower, b.lower, c.lower];
    }
    if (parts === null) continue;
    const month = Number(parts[1]);
    if (month < 1 || month > 12) continue;
    const value = dayValue(Number(parts[0]), month, Number(parts[2]), '0000-01-01');
    if (value !== null) written.push({ value, start: a.start, end: c.end });
  }
};

/**
 * A month without a day: "in December", "this December" (not "this May" or "this March"),
 * and "December 2026". The month name is written with a capital letter.
 */
const monthReadings = (
  text: string,
  tokens: ReadonlyArray<Token>,
  refDay: string,
  written: Reading[],
): void => {
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const month = token === undefined ? undefined : monthOf(token);
    if (token === undefined || month === undefined) continue;
    const previous = tokens[i - 1];
    const next = tokens[i + 1];
    // Only an abbreviation's full stop stands between it and a number ("Dec. 2026").
    const gaps = STOP_ABBREVIATIONS.has(token.lower) ? [' ', '. '] : [' '];
    const nextIsNumber = (length: (n: number) => boolean): boolean =>
      next !== undefined &&
      next.digits &&
      length(next.end - next.start) &&
      gapIs(text, token.end, next.start, ...gaps);
    const dayBefore =
      previous !== undefined &&
      previous.digits &&
      previous.end - previous.start <= 2 &&
      gapIs(text, previous.end, token.start, ' ');
    // A day before or after the month name is a full day, not a month.
    if (dayBefore || nextIsNumber((n) => n <= 2)) continue;
    const after = (word: string): boolean =>
      previous !== undefined &&
      previous.lower === word &&
      gapIs(text, previous.end, token.start, ' ');
    let value: string | null = null;
    let start = token.start;
    let end = token.end;
    if (nextIsNumber((n) => n === 4) && next !== undefined) {
      value = monthValue(Number(next.lower), month, refDay);
      end = next.end;
    } else if (after('in') || (after('this') && month !== 5 && month !== 3)) {
      value = monthValue(null, month, refDay);
      start = previous?.start ?? start;
    }
    if (value !== null) written.push({ value, start, end });
  }
};

/**
 * A day relative to the entry: "tonight", "tomorrow", "this Thursday", "next Thursday".
 * "today" is not read. They are read only when the publication instant is known, but are
 * counted either way, since each names a date. A day label of decision 0024 is read apart
 * from these, by `dayLabelOf`.
 */
const relativeReadings = (
  text: string,
  tokens: ReadonlyArray<Token>,
  reference: Reference,
  relative: Reading[],
): number => {
  const { refDay } = reference;
  let named = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined || token.digits) continue;
    const next = tokens[i + 1];
    let days: number | null = null;
    let end = token.end;
    if (token.lower === 'tonight') {
      days = 0;
    } else if (token.lower === 'tomorrow') {
      days = 1;
    } else if (
      (token.lower === 'this' || token.lower === 'next') &&
      next !== undefined &&
      gapIs(text, token.end, next.start, ' ')
    ) {
      const weekday = WEEKDAYS.get(next.lower);
      if (weekday === undefined) continue;
      const ahead = (weekday - weekdayOf(refDay) + 7) % 7;
      // "this Thursday" may be the reference day itself; "next Thursday" is a later one.
      days = token.lower === 'next' && ahead === 0 ? 7 : ahead;
      end = next.end;
    } else {
      continue;
    }
    named++;
    if (reference.relative)
      relative.push({ value: addDays(refDay, days), start: token.start, end });
  }
  return named;
};

/**
 * The day a label at the very start of a cleaned title gives (decision 0024, rule 3), with
 * the span of its word, or null. Read only when the publication instant is known: otherwise
 * the label is ordinary text.
 */
const dayLabelOf = (title: Piece | undefined, reference: Reference): Reading | null => {
  if (title === undefined || !reference.relative) return null;
  const found = DAY_LABELS.find(([label]) => title.text.startsWith(label));
  if (found === undefined) return null;
  const [label, days] = found;
  return { value: addDays(reference.refDay, days), start: 0, end: label.length - 1 };
};

const readPiece = (piece: Piece, reference: Reference): ReadPiece => {
  const written: Reading[] = [];
  const relative: Reading[] = [];
  const tokens = tokensOf(piece.text);
  libraryReadings(piece, tokens, reference, written);
  numericReadings(piece.text, tokens, written);
  monthReadings(piece.text, tokens, reference.refDay, written);
  const relativeWords = relativeReadings(piece.text, tokens, reference, relative);
  const times = scanTimes(piece.text);
  return {
    piece,
    written,
    relative,
    relativeWords,
    dayWords: dayWordsOf(piece.text, tokens),
    times,
  };
};

const DAY_WORDS: ReadonlySet<string> = new Set(['today', 'tonight', 'tomorrow', 'yesterday']);
/** Abbreviated weekday names; a day word only when written with a capital letter. */
const WEEKDAY_ABBREVIATIONS: ReadonlySet<string> = new Set([
  'mon',
  'tue',
  'tues',
  'wed',
  'thu',
  'thur',
  'thurs',
  'fri',
  'sat',
  'sun',
]);

/**
 * Words that name a day: weekday names, abbreviated ones with a capital ("Sat.", "Thurs"),
 * relative day words, and numbers with a slash.
 */
const dayWordsOf = (text: string, tokens: ReadonlyArray<Token>): ReadonlyArray<Span> => {
  const spans: Span[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (
      WEEKDAYS.has(token.lower) ||
      DAY_WORDS.has(token.lower) ||
      (token.capital && WEEKDAY_ABBREVIATIONS.has(token.lower))
    ) {
      spans.push(token);
    }
    const next = tokens[i + 1];
    if (token.digits && next?.digits === true && gapIs(text, token.end, next.start, '/')) {
      spans.push({ start: token.start, end: next.end });
    }
  }
  return spans;
};

/**
 * True when a time without its own half of the day follows the chosen day directly
 * ("December 14, 18:00", "2026-12-14T18:00"): only a comma, a space or a "T" stands between
 * the day's last digit and the time, and that digit belongs to the chosen date's expression.
 */
const followsChosenDay = (text: string, start: number, chosen: ReadonlyArray<Reading>): boolean => {
  let k = start;
  if (text[k - 1] === 'T') k--;
  else {
    if (text[k - 1] === ' ') k--;
    if (text[k - 1] === ',') k--;
  }
  return k > 0 && isDigitAt(text, k - 1) && chosen.some((r) => r.start < k && k <= r.end);
};

/**
 * The time of the chosen day in one piece (rule 6, "a time belongs to its date"): a time in
 * the same date expression as the day, or the only time of a piece that holds no other date.
 * Undefined when this piece gives none, so the next piece is looked at.
 */
const timeIn = (
  read: ReadPiece,
  dates: ReadonlyArray<Reading>,
  date: string,
): TimeOfDay | null | undefined => {
  const chosen = dates.filter((reading) => reading.value === date);
  const timeOf = (mention: TimeMention): TimeOfDay | null =>
    mention.anchored || followsChosenDay(read.piece.text, mention.start, chosen)
      ? mention.time
      : null;
  for (const reading of chosen) {
    const inside = read.times.find((t) => t.start >= reading.start && t.start < reading.end);
    if (inside !== undefined) return timeOf(inside);
  }
  // Outside the chosen date's own expression, any other day word makes the time another day's.
  const outside = (span: Span): boolean =>
    !chosen.some((r) => span.start >= r.start && span.end <= r.end);
  const otherDate =
    read.written.some((r) => r.value !== date) ||
    read.relative.some((r) => r.value !== date) ||
    read.relativeWords > read.relative.length ||
    read.dayWords.some(outside);
  const [only, second] = read.times;
  return !otherDate && only !== undefined && second === undefined ? timeOf(only) : undefined;
};

// ---------------------------------------------------------------------------------------
// Choosing the date (rule 5, C10)
// ---------------------------------------------------------------------------------------

interface DateWindow {
  readonly refDay: string;
  readonly runDay: string;
  readonly lastDay: string;
}

const isDay = (value: string): boolean => value.length === 10;

const isInside = (value: string, window: DateWindow): boolean => {
  if (isDay(value)) {
    return value >= window.refDay && value >= window.runDay && value <= window.lastDay;
  }
  const last = lastDayOfMonth(value);
  return last >= window.refDay && last >= window.runDay && `${value}-01` <= window.lastDay;
};

/**
 * The earliest date: the earliest month among all dates, and the earliest day in that month
 * when one was read, since a day and its own month are one date and the day is kept.
 */
const choose = (values: ReadonlyArray<string>): string | null => {
  let month: string | null = null;
  for (const value of values) {
    const m = value.slice(0, 7);
    if (month === null || m < month) month = m;
  }
  if (month === null) return null;
  let day: string | null = null;
  for (const value of values) {
    if (isDay(value) && value.startsWith(`${month}-`) && (day === null || value < day)) day = value;
  }
  return day ?? month;
};

// ---------------------------------------------------------------------------------------
// Place and addresses
// ---------------------------------------------------------------------------------------

interface FoundPlace {
  readonly city: string | null;
  readonly venue: string | null;
  readonly timeZone: string | null;
}

/** Text as an event stores it, or null when nothing is left (0017). */
const storedPlaceText = (text: string): string | null => {
  const cut = cutText(text, MAX_PLACE_CODE_POINTS);
  return cut === '' ? null : cut;
};

const matchName = (name: string): string => cleanText(name).toLowerCase();

/**
 * The first configured place whose city, alias or venue the scope holds as whole words (rule
 * 7, C02). Nothing else is ever read as a place.
 */
const findPlace = (
  scope: ReadonlyArray<string>,
  places: ReadonlyArray<Place>,
): FoundPlace | null => {
  const holds = (name: string): boolean => {
    const key = matchName(name);
    return key !== '' && scope.some((lower) => hasPhrase(lower, key));
  };
  for (const place of places) {
    const venue = place.venues.find(holds);
    if (venue === undefined && !holds(place.city) && !place.aliases.some(holds)) continue;
    return {
      city: storedPlaceText(place.city),
      venue: venue === undefined ? null : storedPlaceText(venue),
      timeZone: isIanaZone(place.timeZone) ? place.timeZone : null,
    };
  }
  return null;
};

const hostOf = (url: string): string | null => URL.parse(url)?.hostname.toLowerCase() ?? null;

const isOnHost = (host: string, hosts: ReadonlyArray<string>): boolean =>
  hosts.some((listed) => {
    const name = listed.trim().toLowerCase();
    return name !== '' && (host === name || host.endsWith(`.${name}`));
  });

const sameAddress = (a: string, b: string): boolean =>
  a === b || (URL.parse(a)?.href ?? a) === (URL.parse(b)?.href ?? b);

interface Addresses {
  readonly eventUrl: string | null;
  readonly registrationUrl: string | null;
  readonly livestreamUrl: string | null;
}

const NO_ADDRESSES: Addresses = { eventUrl: null, registrationUrl: null, livestreamUrl: null };

/** Rule 10: only a storable address that is not the source's own, by role. */
const addressesOf = (url: string | null, context: SignalContext): Addresses => {
  if (url === null || !isStorableUrl(url)) return NO_ADDRESSES;
  if (context.sourceUrl !== null && sameAddress(url, context.sourceUrl)) return NO_ADDRESSES;
  const host = hostOf(url);
  return {
    eventUrl: context.firstParty ? url : null,
    registrationUrl: host !== null && isOnHost(host, context.ticketHosts) ? url : null,
    livestreamUrl: host !== null && isOnHost(host, context.videoHosts) ? url : null,
  };
};

// ---------------------------------------------------------------------------------------
// Access (rule 9)
// ---------------------------------------------------------------------------------------

const accessOf = (
  scope: ReadonlyArray<string>,
): { readonly accessClass: AccessClass; readonly registrationState: RegistrationState } => {
  const found = ACCESS.find(([, phrases]) => hasAny(scope, phrases));
  if (found === undefined) return { accessClass: 'unknown', registrationState: 'unknown' };
  const accessClass = found[0];
  if (accessClass !== 'ticketed' && accessClass !== 'registration_required') {
    return { accessClass, registrationState: 'not_applicable' };
  }
  const state = STATES.find(([, phrases]) => hasAny(scope, phrases));
  return { accessClass, registrationState: state === undefined ? 'unknown' : state[0] };
};

// ---------------------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------------------

const isWindow = (days: number): boolean =>
  Number.isInteger(days) && days >= MIN_WINDOW_DAYS && days <= MAX_WINDOW_DAYS;

/**
 * The signal an entry gives, or null when it announces no occasion ahead (rules 1 to 14).
 * Reads only the entry and the context; never a clock, the environment or the network.
 */
export const readEventSignal = (item: FeedItem, context: SignalContext): EventSignal | null => {
  if (!isWindow(context.windowDays)) return null;
  const runDay = localDate(context.now, context.timeZone);
  if (runDay === null) return null;
  const published = item.publishedAt === null ? null : readInstant(item.publishedAt);
  const publishedDay = published === null ? null : localDate(published.millis, context.timeZone);
  const instant = publishedDay === null || published === null ? context.now : published.millis;
  const offset = zoneOffsetMinutes(instant, context.timeZone);
  if (offset === null) return null;
  const reference: Reference = {
    refDay: publishedDay ?? runDay,
    instant,
    offset,
    relative: publishedDay !== null,
  };
  const window: DateWindow = {
    refDay: reference.refDay,
    runDay,
    lastDay: addDays(runDay, context.windowDays),
  };

  // Only the first 20,000 characters of the text, as given, are read (rule 13).
  const rawText = item.text.slice(0, MAX_READ_CHARACTERS);
  const rawTitle = item.title.slice(0, MAX_READ_CHARACTERS);
  const sentences = piecesOf(rawText);
  const titlePieces = piecesOf(rawTitle);
  const titleLower = cleanText(rawTitle).toLowerCase();

  // A day label at the very start of the title (decision 0024, rule 3 and "Added after the
  // review"). It says that something is scheduled, so the title counts without another word
  // for an occasion, and its day is the entry's day: no written date and no other relative day
  // is read from the entry, in the title or in the text.
  const label = dayLabelOf(titlePieces[0], reference);

  // Rules 1 to 3: where a date counts. A text sentence needs a word of 0018's list; the title
  // may also hold a word of 0024's, which counts in a title only.
  const listing = context.entriesAreEvents;
  const holdsOccasion = (lower: string): boolean =>
    OCCASION_WORDS.some((word) => hasPhrase(lower, word));
  const holdsTitleOccasion = (lower: string): boolean =>
    TITLE_OCCASION_WORDS.some(([word, particles]) => hasVerb(lower, word, particles));
  const titleCounts =
    listing ||
    label !== null ||
    holdsOccasion(titleLower) ||
    holdsTitleOccasion(titleLower) ||
    sentences.some((s) => holdsOccasion(s.lower));
  const titleRead = titleCounts ? titlePieces.map((piece) => readPiece(piece, reference)) : [];
  const textRead =
    label !== null
      ? []
      : sentences
          .filter((sentence) => listing || holdsOccasion(sentence.lower))
          .map((sentence) => readPiece(sentence, reference));
  const counted = [...titleRead, ...textRead];

  // With a label, its day is the only date, read in the first title piece. Otherwise a written
  // date wins over a relative one: relative days count only when no day and no month is
  // written where a date counts.
  const labelRead = titleRead[0];
  const anyWritten = counted.some((read) => read.written.length > 0);
  const datesOf = (read: ReadPiece): ReadonlyArray<Reading> =>
    label !== null
      ? read === labelRead
        ? [label]
        : []
      : anyWritten
        ? read.written
        : read.relative;
  const values = counted.flatMap((read) =>
    datesOf(read)
      .map((reading) => reading.value)
      .filter((value) => isInside(value, window)),
  );
  const date = choose(values);
  if (date === null) return null;

  // The details come from the title and the first sentence of the text that holds the date.
  const holds = (read: ReadPiece): boolean => datesOf(read).some((r) => r.value === date);
  const sentence = textRead.find(holds);
  const timePieces = [...titleRead.filter(holds), ...(sentence === undefined ? [] : [sentence])];
  const scope = [titleLower, ...(sentence === undefined ? [] : [sentence.piece.lower])];

  let time: TimeOfDay | null = null;
  if (isDay(date)) {
    for (const read of timePieces) {
      const found = timeIn(read, datesOf(read), date);
      if (found !== undefined) {
        time = found;
        break;
      }
    }
  }
  const place = findPlace(scope, context.places);
  const timeZone = time === null ? null : (time.zone ?? place?.timeZone ?? null);

  const wording: Wording = hasAny(scope, HYPOTHETICAL)
    ? 'hypothetical'
    : hasAny(scope, HEDGED)
      ? 'hedged'
      : 'plain';
  const notice = hasAny(scope, CANCELLED)
    ? 'cancelled'
    : hasAny(scope, POSTPONED)
      ? 'postponed'
      : null;

  const title = cutText(item.title, MAX_TITLE_CODE_POINTS);
  return {
    facts: {
      title: title === '' ? UNTITLED : title,
      date,
      startTime: time?.text ?? null,
      timeZone,
      city: place?.city ?? null,
      venue: place?.venue ?? null,
      organizer: null,
      ...addressesOf(item.url, context),
      eventClass: 'unknown',
      ...accessOf([titleLower, cleanText(rawText).toLowerCase()]),
    },
    wording,
    attributed: hasAny(scope, ATTRIBUTION),
    notice,
  };
};
