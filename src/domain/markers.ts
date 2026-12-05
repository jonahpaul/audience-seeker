// The markers file, `state/markers.json` (docs/decisions/0006, "The run", and 0009; the
// stored-state parts of C11 and C13).
//
// Pure: no IO, no clock, no environment access.
//
// Per source, the validators of its last successful answer (ETag and Last-Modified), sent
// back on the next request, and `checked`, the start of the tick of the last run in which the
// source gave a usable answer; and the date of the newest digest. The file is canonical and
// sorted by source. The encoder writes version 2; the decoder also reads version 1, whose
// entries have no `checked` and decode with `checked: null`. The decoder follows records.ts
// and health.ts: unknown keys, a wrong version, a missing field, a repeated source or a date
// or instant that does not exist all fail, and every issue is a fixed path and code, so
// nothing from the file reaches the error.
import { Result } from 'effect';

import { encodeCanonical } from './canonical.js';
import type { SourceId } from './config.js';
import { isRealDate, isUtcInstant } from './dates.js';
import {
  ABSENT,
  hasUnknownKey,
  isRecord,
  Issues,
  own,
  requiredArray,
  requiredString,
  sourceIdOf,
  UNKNOWN,
} from './decoding.js';
import type { StateError, StateIssueCode } from './records.js';

export interface SourceMarkers {
  readonly source: SourceId;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly checked: string | null; // 'YYYY-MM-DDTHH:MM:SS.sssZ'
}

export interface Markers {
  readonly latestDigest: string | null; // 'YYYY-MM-DD' of the newest digest file
  readonly sources: ReadonlyArray<SourceMarkers>; // sorted by source
}

export const EMPTY_MARKERS: Markers = { latestDigest: null, sources: [] };

/** The version the encoder writes. */
const FILE_VERSION = 2;
/** The version before 0009, still read: its entries have no `checked`. */
const VERSION_WITHOUT_CHECKED = 1;
const FILE_KEYS: ReadonlyArray<string> = ['latest_digest', 'sources', 'version'];
const ENTRY_KEYS: ReadonlyArray<string> = ['checked', 'etag', 'last_modified', 'source'];
const ENTRY_KEYS_WITHOUT_CHECKED: ReadonlyArray<string> = ['etag', 'last_modified', 'source'];

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sortedBySource = (sources: Iterable<SourceMarkers>): ReadonlyArray<SourceMarkers> =>
  [...sources].sort((a, b) => byCodeUnit(a.source, b.source));

/**
 * A marker value that can be sent back as a request header: not empty, and without the
 * characters a header value cannot hold (NUL, CR, LF).
 */
const HEADER_UNSAFE: ReadonlyArray<string> = [String.fromCharCode(0), '\r', '\n'];
const isMarkerValue = (text: string): boolean =>
  text !== '' && !HEADER_UNSAFE.some((character) => text.includes(character));

/** The canonical text of the markers file, always version 2. */
export const encodeMarkersFile = (markers: Markers): string =>
  encodeCanonical({
    latest_digest: markers.latestDigest,
    sources: sortedBySource(markers.sources).map((entry) => ({
      checked: entry.checked,
      etag: entry.etag,
      last_modified: entry.lastModified,
      source: entry.source,
    })),
    version: FILE_VERSION,
  });

type StateIssues = Issues<StateIssueCode>;

/** The error for input that is not an object, and for input that makes decoding fail. */
const notAnObject = (): StateError => ({
  _tag: 'StateError',
  issues: [{ path: '', code: 'wrong_type' }],
});

/** A field that is null or a string passing `isValid`; `ok` is false after recording one issue. */
const nullableString = (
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

/**
 * The file's `version`: 1 or 2, or null after recording one issue. Entries of a file whose
 * version is missing or refused are checked against the current format, version 2.
 */
const decodeVersion = (value: unknown, issues: StateIssues): number | null => {
  if (value === ABSENT) issues.add('version', 'missing');
  else if (typeof value !== 'number') issues.add('version', 'wrong_type');
  else if (value !== FILE_VERSION && value !== VERSION_WITHOUT_CHECKED) {
    issues.add('version', 'invalid_value');
  } else return value;
  return null;
};

const decodeEntry = (
  raw: unknown,
  path: string,
  hasChecked: boolean,
  seenSources: Set<string>,
  issues: StateIssues,
): SourceMarkers | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  const local: StateIssues = new Issues();

  const known = hasChecked ? ENTRY_KEYS : ENTRY_KEYS_WITHOUT_CHECKED;
  if (hasUnknownKey(raw, known)) local.add(at(UNKNOWN), 'unknown_key');

  const sourceText = requiredString(own(raw, 'source'), at('source'), local);
  let source: SourceId | null = null;
  if (sourceText !== undefined) {
    source = sourceIdOf(sourceText);
    if (source === null) {
      local.add(at('source'), 'invalid_value');
    } else if (seenSources.has(source)) {
      local.add(at('source'), 'duplicate_id');
      source = null;
    } else {
      seenSources.add(source);
    }
  }

  const etag = nullableString(own(raw, 'etag'), at('etag'), isMarkerValue, local);
  const lastModified = nullableString(
    own(raw, 'last_modified'),
    at('last_modified'),
    isMarkerValue,
    local,
  );
  const checked = hasChecked
    ? nullableString(own(raw, 'checked'), at('checked'), isUtcInstant, local)
    : { ok: true, value: null };

  for (const issue of local.sorted()) issues.add(issue.path, issue.code);
  if (!local.isEmpty || source === null || !etag.ok || !lastModified.ok || !checked.ok) {
    return undefined;
  }
  return {
    source,
    etag: etag.value,
    lastModified: lastModified.value,
    checked: checked.value,
  };
};

const decodeFile = (input: unknown): Result.Result<Markers, StateError> => {
  if (!isRecord(input)) return Result.fail(notAnObject());
  const issues: StateIssues = new Issues();
  if (hasUnknownKey(input, FILE_KEYS)) issues.add(UNKNOWN, 'unknown_key');
  const version = decodeVersion(own(input, 'version'), issues);
  const hasChecked = version !== VERSION_WITHOUT_CHECKED;

  const latestDigest = nullableString(
    own(input, 'latest_digest'),
    'latest_digest',
    isRealDate,
    issues,
  );

  const list = requiredArray(own(input, 'sources'), 'sources', issues);
  const sources: SourceMarkers[] = [];
  if (list !== undefined) {
    const seenSources = new Set<string>();
    // An indexed loop, so that a hole is visited and reported as wrong_type.
    for (let index = 0; index < list.length; index++) {
      const path = `sources[${String(index)}]`;
      const entry = decodeEntry(list[index], path, hasChecked, seenSources, issues);
      if (entry !== undefined) sources.push(entry);
    }
  }

  if (!issues.isEmpty) return Result.fail({ _tag: 'StateError', issues: issues.sorted() });
  return Result.succeed({ latestDigest: latestDigest.value, sources: sortedBySource(sources) });
};

/** Decodes the parsed JSON of the markers file, version 1 or 2. Never throws. */
export const decodeMarkersFile = (input: unknown): Result.Result<Markers, StateError> => {
  try {
    return decodeFile(input);
  } catch {
    // Not the output of JSON.parse (a revoked proxy, a throwing getter). The thrown value
    // may hold input text, so nothing from it is kept.
    return Result.fail(notAnObject());
  }
};
