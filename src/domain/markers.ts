// The markers file, `state/markers.json` (docs/decisions/0006, "The run"; the stored-state
// parts of C11 and C13).
//
// Pure: no IO, no clock, no environment access.
//
// Per source, the validators of its last successful answer (ETag and Last-Modified), sent
// back on the next request; and the date of the newest digest. The file is canonical and
// sorted by source. The decoder follows records.ts and health.ts: unknown keys, a wrong
// version, a missing field, a repeated source or a date that does not exist all fail, and
// every issue is a fixed path and code, so nothing from the file reaches the error.
import { Result } from 'effect';

import { encodeCanonical } from './canonical.js';
import type { SourceId } from './config.js';
import { isRealDate } from './dates.js';
import {
  ABSENT,
  checkVersion,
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
}

export interface Markers {
  readonly latestDigest: string | null; // 'YYYY-MM-DD' of the newest digest file
  readonly sources: ReadonlyArray<SourceMarkers>; // sorted by source
}

export const EMPTY_MARKERS: Markers = { latestDigest: null, sources: [] };

const FILE_VERSION = 1;
const FILE_KEYS: ReadonlyArray<string> = ['latest_digest', 'sources', 'version'];
const ENTRY_KEYS: ReadonlyArray<string> = ['etag', 'last_modified', 'source'];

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

/** The canonical text of the markers file. */
export const encodeMarkersFile = (markers: Markers): string =>
  encodeCanonical({
    latest_digest: markers.latestDigest,
    sources: sortedBySource(markers.sources).map((entry) => ({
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

const decodeEntry = (
  raw: unknown,
  path: string,
  seenSources: Set<string>,
  issues: StateIssues,
): SourceMarkers | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  const local: StateIssues = new Issues();

  if (hasUnknownKey(raw, ENTRY_KEYS)) local.add(at(UNKNOWN), 'unknown_key');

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

  for (const issue of local.sorted()) issues.add(issue.path, issue.code);
  if (!local.isEmpty || source === null || !etag.ok || !lastModified.ok) return undefined;
  return { source, etag: etag.value, lastModified: lastModified.value };
};

const decodeFile = (input: unknown): Result.Result<Markers, StateError> => {
  if (!isRecord(input)) return Result.fail(notAnObject());
  const issues: StateIssues = new Issues();
  if (hasUnknownKey(input, FILE_KEYS)) issues.add(UNKNOWN, 'unknown_key');
  checkVersion(own(input, 'version'), 'version', FILE_VERSION, issues);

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
      const entry = decodeEntry(list[index], `sources[${String(index)}]`, seenSources, issues);
      if (entry !== undefined) sources.push(entry);
    }
  }

  if (!issues.isEmpty) return Result.fail({ _tag: 'StateError', issues: issues.sorted() });
  return Result.succeed({ latestDigest: latestDigest.value, sources: sortedBySource(sources) });
};

/** Decodes the parsed JSON of the markers file. Never throws. */
export const decodeMarkersFile = (input: unknown): Result.Result<Markers, StateError> => {
  try {
    return decodeFile(input);
  } catch {
    // Not the output of JSON.parse (a revoked proxy, a throwing getter). The thrown value
    // may hold input text, so nothing from it is kept.
    return Result.fail(notAnObject());
  }
};
