// JSON-API adapter (docs/decisions/0008, with pages from 0010 and address templates from 0015;
// contracts C08 and C12): a JSON array of items to FeedItems, through a mapping that comes from
// configuration.
//
// Pure and synchronous: no IO, no network, no clock. Everything here is fetched text, and it
// is only ever read as data (C12): the body is parsed by the platform's JSON parser, which
// builds values and runs nothing, and no value in it is followed here. The one address a
// page may name, at the mapping's `next` path, is returned as text; the run decides whether
// it may be requested.
//
// What it guards against:
// - A changed or broken answer read as an empty list (C08). A body that is not JSON, or where
//   the items path does not lead to an array, is Malformed. So is a non-empty array from
//   which no item can be made, or in which no element read has a string at the title path:
//   a renamed field must show as a format change. Only an empty array is an empty success.
// - A path that walks into a prototype. A path is followed through own properties of plain
//   objects only, never through an array, a string or an object with another prototype.
//   JSON.parse creates a `__proto__` key in the body as an ordinary own property, so nothing
//   in the body changes a prototype either.
// - A numeric key that loses digits. JSON.parse turns 9007199254740993 into ...992, so two
//   items could share a key. Every number is read together with the text it was written as
//   (the reviver's `context.source`, which Node 24 provides; TypeScript's lib does not type
//   it yet, hence the optional `unknown` parameter), and a numeric key keeps that text.
// - A body nested deeply enough to exhaust the stack. With a reviver, the platform walks the
//   parsed value recursively and throws a RangeError a few thousand levels down, at a depth
//   that depends on the stack in use. A linear scan refuses anything nested deeper than
//   MAX_DEPTH first, so the limit is the same everywhere; the parse is still guarded.
// - Markup in stored records: title and text go through `toPlainText`, as in the feed adapter.
// - An entry address built from fetched text (docs/decisions/0015, rule 6). With a
//   `url_template`, the key is percent-encoded before it replaces `{key}`, so it can add no
//   parameter, path segment or fragment of its own, and the built address must be https on the
//   template's own host. An entry whose address cannot be built is skipped.
//
// Linear in the size of the body: one scan, one parse, one reviver call per value, and at
// most MAX_ELEMENTS elements with at most a few short paths each.
import { Result } from 'effect';

import type { JsonMapping } from '../domain/config.js';
import { isRecord, parseHttpUrl } from '../domain/decoding.js';
import type { FeedItem } from '../domain/records.js';
import { type Malformed, toPlainText } from './feed.js';

const MALFORMED: Malformed = { _tag: 'Malformed' };

/** Elements read from one array, in order, skipped ones included; the rest are ignored. */
const MAX_ELEMENTS = 500;

/** The deepest nesting of arrays and objects accepted. Real item lists use a handful. */
const MAX_DEPTH = 256;

// ---------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------

/** A number from the body, with the text it was written as (null when the runtime gave none). */
class JsonNumber {
  readonly value: number;
  readonly source: string | null;
  constructor(value: number, source: string | null) {
    this.value = value;
    this.source = source;
  }
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;

/**
 * True when no array or object in the text is nested deeper than MAX_DEPTH. Brackets inside
 * strings are skipped. For text that is not JSON the answer does not matter: the parser
 * refuses it either way.
 */
const nestingWithinLimit = (text: string): boolean => {
  let depth = 0;
  let inString = false;
  const length = text.length;
  for (let i = 0; i < length; i += 1) {
    const code = text.charCodeAt(i);
    if (inString) {
      if (code === BACKSLASH) i += 1;
      else if (code === QUOTE) inString = false;
    } else if (code === QUOTE) {
      inString = true;
    } else if (code === OPEN_BRACKET || code === OPEN_BRACE) {
      depth += 1;
      if (depth > MAX_DEPTH) return false;
    } else if (code === CLOSE_BRACKET || code === CLOSE_BRACE) {
      depth -= 1;
    }
  }
  return true;
};

/** The source text the parser passes to the reviver for a primitive value, when it does. */
const sourceOf = (context: unknown): string | null => {
  if (!isRecord(context) || !Object.hasOwn(context, 'source')) return null;
  const source = context['source'];
  return typeof source === 'string' ? source : null;
};

/** Every number becomes a JsonNumber; every other value is kept as parsed. */
const keepNumberText = (_key: string, value: unknown, context?: unknown): unknown =>
  typeof value === 'number' ? new JsonNumber(value, sourceOf(context)) : value;

const NOT_JSON = Symbol('not JSON');

const parseBody = (body: string): unknown => {
  if (!nestingWithinLimit(body)) return NOT_JSON;
  try {
    return JSON.parse(body, keepNumberText) as unknown;
  } catch {
    // The parser's message may quote the body, so it is not kept.
    return NOT_JSON;
  }
};

// ---------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------

/** An object made by JSON.parse: not an array, not a JsonNumber, no other prototype. */
const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

const NOWHERE = Symbol('nowhere');

/** The names of a path; the empty path names the value itself. */
const namesOf = (path: string): ReadonlyArray<string> => (path === '' ? [] : path.split('.'));

/** The value the names lead to, through own properties of plain objects only. */
const follow = (value: unknown, names: ReadonlyArray<string>): unknown => {
  let current = value;
  for (const name of names) {
    if (!isPlainObject(current) || !Object.hasOwn(current, name)) return NOWHERE;
    current = current[name];
  }
  return current;
};

// ---------------------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------------------

/** One White_Space character. Every one of them is a single UTF-16 code unit. */
const WHITE_SPACE_CHAR = /^\p{White_Space}$/u;

const isWhiteSpaceAt = (text: string, index: number): boolean =>
  WHITE_SPACE_CHAR.test(text.charAt(index));

/** White_Space removed from both ends by a scan from each end, as in the feed adapter. */
const trimWhiteSpace = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (start < end && isWhiteSpaceAt(text, start)) start += 1;
  while (end > start && isWhiteSpaceAt(text, end - 1)) end -= 1;
  return text.slice(start, end);
};

/** A string trimmed, or null when the value is not a string or is blank. */
const trimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const text = trimWhiteSpace(value);
  return text === '' ? null : text;
};

/** A string key trimmed, or a finite number as the digits written in the body; else null. */
const keyText = (value: unknown): string | null => {
  if (value instanceof JsonNumber) {
    return Number.isFinite(value.value) ? value.source : null;
  }
  return trimmedString(value);
};

/** `YYYY-MM-DDTHH:mm:ss` with nothing after it: an instant written without its offset. */
const NO_OFFSET = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}$/;

const publishedAtOf = (value: unknown, isUtc: boolean): string | null => {
  if (typeof value !== 'string') return null;
  return isUtc && NO_OFFSET.test(value) ? `${value}Z` : value;
};

const plainTextOf = (value: unknown): string =>
  typeof value === 'string' ? toPlainText(value) : '';

/** A mapping's `url_template` with the host (and port) every built address must keep. */
interface UrlTemplate {
  readonly text: string;
  readonly host: string | null; // null: the template is not an https address, so nothing is built
}

/** The placeholder a template holds exactly once (docs/decisions/0015, rule 6). */
const KEY_PLACEHOLDER = '{key}';

const templateOf = (text: string | undefined): UrlTemplate | null => {
  if (text === undefined) return null;
  const parsed = parseHttpUrl(text);
  return { text, host: parsed?.protocol === 'https:' ? parsed.host : null };
};

/**
 * The entry's address built from its key (docs/decisions/0015, rule 6), or null when none can
 * be: the key has no UTF-8 form (a lone surrogate), or the result is not an https address on
 * the template's host with no user information.
 */
const builtAddress = (template: UrlTemplate, key: string): string | null => {
  if (template.host === null) return null;
  let encoded: string;
  try {
    encoded = encodeURIComponent(key);
  } catch {
    return null; // the runtime's message is not kept
  }
  // A function, so that no `$` pattern in the replacement is interpreted.
  const text = template.text.replace(KEY_PLACEHOLDER, () => encoded);
  const parsed = parseHttpUrl(text);
  if (parsed === null || parsed.protocol !== 'https:' || parsed.host !== template.host) return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  return text;
};

interface Paths {
  readonly key: ReadonlyArray<string>;
  readonly url: ReadonlyArray<string> | null;
  readonly template: UrlTemplate | null; // replaces `url` when present
  readonly title: ReadonlyArray<string>;
  readonly text: ReadonlyArray<string> | null;
  readonly publishedAt: ReadonlyArray<string> | null;
}

const optionalNames = (path: string | undefined): ReadonlyArray<string> | null =>
  path === undefined ? null : namesOf(path);

interface ReadElement {
  readonly item: FeedItem | null; // null: the element is skipped
  readonly hasTitle: boolean; // a string, even an empty one, at the title path
}

const SKIPPED: ReadElement = { item: null, hasTitle: false };

const readElement = (element: unknown, paths: Paths, isUtc: boolean): ReadElement => {
  if (!isPlainObject(element)) return SKIPPED;
  const at = (names: ReadonlyArray<string> | null): unknown =>
    names === null ? NOWHERE : follow(element, names);
  const title = at(paths.title);
  const hasTitle = typeof title === 'string';
  let url: string | null;
  let key: string | null;
  if (paths.template === null) {
    url = trimmedString(at(paths.url));
    key = keyText(at(paths.key)) ?? url;
  } else {
    // The address comes from the key alone; an entry without one, or whose address cannot be
    // built, is skipped like an entry with neither key nor link.
    key = keyText(at(paths.key));
    url = key === null ? null : builtAddress(paths.template, key);
    if (url === null) return { item: null, hasTitle };
  }
  if (key === null) return { item: null, hasTitle };
  const item: FeedItem = {
    key,
    url,
    title: plainTextOf(title),
    text: plainTextOf(at(paths.text)),
    publishedAt: publishedAtOf(at(paths.publishedAt), isUtc),
  };
  return { item, hasTitle };
};

// ---------------------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------------------

/** The items of a parsed document through the source's mapping (docs/decisions/0008). */
const readItems = (
  document: unknown,
  mapping: JsonMapping,
): Result.Result<ReadonlyArray<FeedItem>, Malformed> => {
  const list = follow(document, namesOf(mapping.items));
  if (!Array.isArray(list)) return Result.fail(MALFORMED);
  const elements: ReadonlyArray<unknown> = list;

  const paths: Paths = {
    key: namesOf(mapping.key),
    url: optionalNames(mapping.url),
    template: templateOf(mapping.urlTemplate),
    title: namesOf(mapping.title),
    text: optionalNames(mapping.text),
    publishedAt: optionalNames(mapping.publishedAt),
  };
  const items: FeedItem[] = [];
  let anyTitle = false;
  const count = Math.min(elements.length, MAX_ELEMENTS);
  for (let i = 0; i < count; i += 1) {
    const read = readElement(elements[i], paths, mapping.publishedAtIsUtc);
    if (read.hasTitle) anyTitle = true;
    if (read.item !== null) items.push(read.item);
  }
  // Only an empty array is a quiet day. A non-empty one that gives no item, or in which no
  // element read has a title, is a renamed field or a changed answer (C08).
  if (count > 0 && (items.length === 0 || !anyTitle)) return Result.fail(MALFORMED);
  return Result.succeed(items);
};

/** A JSON body to items through the source's mapping. Pure. */
export const parseJsonItems = (
  body: string,
  mapping: JsonMapping,
): Result.Result<ReadonlyArray<FeedItem>, Malformed> => {
  const document = parseBody(body);
  if (document === NOT_JSON) return Result.fail(MALFORMED);
  return readItems(document, mapping);
};

// ---------------------------------------------------------------------------------------
// Pages (docs/decisions/0010)
// ---------------------------------------------------------------------------------------

/** One page of a paged listing: its items, and the next address as written, or null. */
export interface JsonPage {
  readonly items: ReadonlyArray<FeedItem>;
  readonly next: string | null; // as written in the body, trimmed; null at the end
}

/**
 * The value at the mapping's `next` path: null when the mapping names none, when the path
 * leads nowhere or when the value is null; the trimmed text of a string that is not blank.
 * Anything else (a number, an object, an array, a boolean, a blank string) is BAD_NEXT.
 */
const BAD_NEXT = Symbol('bad next');

const readNext = (document: unknown, mapping: JsonMapping): string | null | typeof BAD_NEXT => {
  if (mapping.next === undefined) return null;
  const value = follow(document, namesOf(mapping.next));
  if (value === NOWHERE || value === null) return null;
  return trimmedString(value) ?? BAD_NEXT;
};

/**
 * A JSON body to one page through the source's mapping. Pure. The next address is returned
 * as data and is not checked or followed here (C12): whether it may be requested is the
 * run's decision.
 */
export const parseJsonPage = (
  body: string,
  mapping: JsonMapping,
): Result.Result<JsonPage, Malformed> => {
  const document = parseBody(body);
  if (document === NOT_JSON) return Result.fail(MALFORMED);
  const items = readItems(document, mapping);
  if (Result.isFailure(items)) return Result.fail(MALFORMED);
  const next = readNext(document, mapping);
  if (next === BAD_NEXT) return Result.fail(MALFORMED);
  return Result.succeed({ items: items.success, next });
};
