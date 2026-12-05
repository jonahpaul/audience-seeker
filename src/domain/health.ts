// Source health and the health file (docs/decisions/0004; the stored-state part of C09).
//
// Pure: no IO, no clock, no environment access. `today` is passed in.
//
// A failed or malformed source is recorded as such, so it looks different from a source
// that answered with nothing new. The decoder follows records.ts: paths and codes only.
import { Result } from 'effect';

import { encodeCanonical } from './canonical.js';
import type { SourceId } from './config.js';
import { isRealDate } from './dates.js';
import {
  checkVersion,
  hasUnknownKey,
  isRecord,
  Issues,
  oneOf,
  own,
  requiredArray,
  requiredString,
  sourceIdOf,
  UNKNOWN,
} from './decoding.js';
import type { StateError, StateIssueCode } from './records.js';

export type HealthState = 'ok' | 'failing' | 'format_changed';

export interface SourceHealth {
  readonly source: SourceId;
  readonly state: HealthState;
  readonly since: string; // 'YYYY-MM-DD': the day the source entered this state
}

/** What one run found for one source. A response that was not modified counts as 'ok'. */
export type RunOutcome = 'ok' | 'failed' | 'malformed';

const STATE_OF: Readonly<Record<RunOutcome, HealthState>> = {
  ok: 'ok',
  failed: 'failing',
  malformed: 'format_changed',
};

const STATES: ReadonlyArray<HealthState> = ['ok', 'failing', 'format_changed'];

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sortedBySource = (health: Iterable<SourceHealth>): ReadonlyArray<SourceHealth> =>
  [...health].sort((a, b) => byCodeUnit(a.source, b.source));

export const updateHealth = (input: {
  readonly stored: ReadonlyArray<SourceHealth>;
  readonly outcomes: ReadonlyArray<{ readonly source: SourceId; readonly outcome: RunOutcome }>;
  readonly activeSources: ReadonlyArray<SourceId>;
  readonly today: string;
}): ReadonlyArray<SourceHealth> => {
  const active = new Set<string>(input.activeSources);
  const result = new Map<string, SourceHealth>();
  // Stored entries of sources that are no longer active are dropped.
  for (const entry of input.stored) {
    if (active.has(entry.source) && !result.has(entry.source)) result.set(entry.source, entry);
  }
  // The last outcome for a source wins; an outcome for an inactive source is ignored.
  const latest = new Map<SourceId, RunOutcome>();
  for (const { source, outcome } of input.outcomes) {
    if (active.has(source)) latest.set(source, outcome);
  }
  for (const [source, outcome] of latest) {
    const state = STATE_OF[outcome];
    if (result.get(source)?.state === state) continue; // keeps its `since`
    result.set(source, { source, state, since: input.today });
  }
  return sortedBySource(result.values());
};

const FILE_VERSION = 1;
const FILE_KEYS: ReadonlyArray<string> = ['sources', 'version'];
const ENTRY_KEYS: ReadonlyArray<string> = ['since', 'source', 'state'];

export const encodeHealthFile = (health: ReadonlyArray<SourceHealth>): string =>
  encodeCanonical({
    sources: sortedBySource(health).map((entry) => ({
      since: entry.since,
      source: entry.source,
      state: entry.state,
    })),
    version: FILE_VERSION,
  });

type StateIssues = Issues<StateIssueCode>;

/** The error for input that is not an object, and for input that makes decoding fail. */
const notAnObject = (): StateError => ({
  _tag: 'StateError',
  issues: [{ path: '', code: 'wrong_type' }],
});

const decodeEntry = (
  raw: unknown,
  path: string,
  seenSources: Set<string>,
  issues: StateIssues,
): SourceHealth | undefined => {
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

  const state = oneOf(own(raw, 'state'), STATES, at('state'), local);

  let since = requiredString(own(raw, 'since'), at('since'), local);
  if (since !== undefined && !isRealDate(since)) {
    local.add(at('since'), 'invalid_value');
    since = undefined;
  }

  for (const issue of local.sorted()) issues.add(issue.path, issue.code);
  if (!local.isEmpty || source === null || state === undefined || since === undefined) {
    return undefined;
  }
  return { source, state, since };
};

const decodeFile = (input: unknown): Result.Result<ReadonlyArray<SourceHealth>, StateError> => {
  if (!isRecord(input)) return Result.fail(notAnObject());
  const issues: StateIssues = new Issues();
  if (hasUnknownKey(input, FILE_KEYS)) issues.add(UNKNOWN, 'unknown_key');
  checkVersion(own(input, 'version'), 'version', FILE_VERSION, issues);

  const list = requiredArray(own(input, 'sources'), 'sources', issues);
  const health: SourceHealth[] = [];
  if (list !== undefined) {
    const seenSources = new Set<string>();
    // An indexed loop, so that a hole is visited and reported as wrong_type.
    for (let index = 0; index < list.length; index++) {
      const entry = decodeEntry(list[index], `sources[${String(index)}]`, seenSources, issues);
      if (entry !== undefined) health.push(entry);
    }
  }

  if (!issues.isEmpty) return Result.fail({ _tag: 'StateError', issues: issues.sorted() });
  return Result.succeed(health);
};

/** Decodes the parsed JSON of the health file. Never throws. */
export const decodeHealthFile = (
  input: unknown,
): Result.Result<ReadonlyArray<SourceHealth>, StateError> => {
  try {
    return decodeFile(input);
  } catch {
    // Not the output of JSON.parse (a revoked proxy, a throwing getter). The thrown value
    // may hold input text, so nothing from it is kept.
    return Result.fail(notAnObject());
  }
};
