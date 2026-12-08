// The signals file, state/signals.json (docs/decisions/0021, "What is added" and "Settled while
// the tests were written"; contracts C09, C13 and C18).
//
// What scoring needs from each entry's text, kept because the text itself is never stored: the
// wording, whether the entry says the organizer announced it, whether it is a scheduled stream,
// and a notice of cancellation or postponement. Nothing of the text is held. Each signal also
// keeps the content hash of the record it was read from ("Added after the review"), so that a
// change the evidence file already holds is still seen as a change by the events step.
//
// Pure: no IO, no clock, no environment access. The decoder is written by hand like the evidence
// file's (docs/decisions/0004): every issue is a fixed path and a fixed code, so no value from the
// file reaches the error.
import { Result } from 'effect';

import { encodeCanonical } from './canonical.js';
import {
  ABSENT,
  checkVersion,
  hasUnknownKey,
  isRecord,
  Issues,
  oneOf,
  own,
  requiredArray,
  UNKNOWN,
} from './decoding.js';
import type { Wording } from './event-signal.js';
import {
  checkedString,
  EVIDENCE_ID_SHAPE,
  notAnObject,
  toStateError,
  type StateError,
  type StateIssues,
} from './records.js';

export interface StoredSignal {
  readonly id: string; // evidence id
  readonly contentHash: string; // the record's content hash when the signal was read
  readonly wording: Wording;
  readonly attributed: boolean;
  readonly livestream: boolean;
  readonly notice: 'cancelled' | 'postponed' | null;
}

const FILE_VERSION = 1;
const FILE_KEYS: ReadonlyArray<string> = ['signals', 'version'];
const SIGNAL_KEYS: ReadonlyArray<string> = [
  'attributed',
  'content_hash',
  'id',
  'livestream',
  'notice',
  'wording',
];
/** A content hash, as the evidence file stores it: 64 lower-case hex characters. */
const HASH_SHAPE = /^[0-9a-f]{64}$/;
const WORDINGS: ReadonlyArray<Wording> = ['plain', 'hedged', 'hypothetical'];
const NOTICES: ReadonlyArray<'cancelled' | 'postponed'> = ['cancelled', 'postponed'];

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The canonical text of the signals file: version 1, signals sorted by id. */
export const encodeSignalsFile = (signals: ReadonlyArray<StoredSignal>): string => {
  const written = signals.map((signal) => {
    const record = {
      attributed: signal.attributed,
      content_hash: signal.contentHash,
      id: signal.id,
      livestream: signal.livestream,
      notice: signal.notice,
      wording: signal.wording,
    };
    return { id: signal.id, record, text: encodeCanonical(record) };
  });
  // Ties on the id (never in a decoded file) are broken by the text, so order never matters.
  written.sort((x, y) => byCodeUnit(x.id, y.id) || byCodeUnit(x.text, y.text));
  return encodeCanonical({ signals: written.map((entry) => entry.record), version: FILE_VERSION });
};

/** A required boolean, or undefined after recording one issue. */
const requiredBoolean = (
  value: unknown,
  path: string,
  issues: StateIssues,
): boolean | undefined => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (typeof value !== 'boolean') issues.add(path, 'wrong_type');
  else return value;
  return undefined;
};

/** `notice`: null or one of the two notices; `ok` is false after recording one issue. */
const decodeNotice = (
  value: unknown,
  path: string,
  issues: StateIssues,
): { readonly ok: boolean; readonly value: StoredSignal['notice'] } => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (value === null) return { ok: true, value: null };
  else if (typeof value !== 'string') issues.add(path, 'wrong_type');
  else {
    const notice = NOTICES.find((candidate) => candidate === value);
    if (notice !== undefined) return { ok: true, value: notice };
    issues.add(path, 'invalid_value');
  }
  return { ok: false, value: null };
};

const decodeSignal = (
  raw: unknown,
  path: string,
  seenIds: Set<string>,
  issues: StateIssues,
): StoredSignal | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  const local: StateIssues = new Issues();

  if (hasUnknownKey(raw, SIGNAL_KEYS)) local.add(at(UNKNOWN), 'unknown_key');

  let id = checkedString(own(raw, 'id'), at('id'), (text) => EVIDENCE_ID_SHAPE.test(text), local);
  if (id !== undefined) {
    // A repeated id is refused at the later entry.
    if (seenIds.has(id)) {
      local.add(at('id'), 'duplicate_id');
      id = undefined;
    } else {
      seenIds.add(id);
    }
  }
  const contentHash = checkedString(
    own(raw, 'content_hash'),
    at('content_hash'),
    (text) => HASH_SHAPE.test(text),
    local,
  );
  const wording = oneOf(own(raw, 'wording'), WORDINGS, at('wording'), local);
  const attributed = requiredBoolean(own(raw, 'attributed'), at('attributed'), local);
  const livestream = requiredBoolean(own(raw, 'livestream'), at('livestream'), local);
  const notice = decodeNotice(own(raw, 'notice'), at('notice'), local);

  for (const issue of local.sorted()) issues.add(issue.path, issue.code);
  if (
    !local.isEmpty ||
    id === undefined ||
    contentHash === undefined ||
    wording === undefined ||
    attributed === undefined ||
    livestream === undefined ||
    !notice.ok
  ) {
    return undefined;
  }
  return { id, contentHash, wording, attributed, livestream, notice: notice.value };
};

const decodeFile = (input: unknown): Result.Result<ReadonlyArray<StoredSignal>, StateError> => {
  if (!isRecord(input)) return Result.fail(notAnObject());
  const issues: StateIssues = new Issues();
  if (hasUnknownKey(input, FILE_KEYS)) issues.add(UNKNOWN, 'unknown_key');
  checkVersion(own(input, 'version'), 'version', FILE_VERSION, issues);

  const list = requiredArray(own(input, 'signals'), 'signals', issues);
  const signals: StoredSignal[] = [];
  if (list !== undefined) {
    const seenIds = new Set<string>();
    // An indexed loop, so that a hole is visited and reported as wrong_type.
    for (let index = 0; index < list.length; index++) {
      const signal = decodeSignal(list[index], `signals[${String(index)}]`, seenIds, issues);
      if (signal !== undefined) signals.push(signal);
    }
  }

  if (!issues.isEmpty) return Result.fail(toStateError(issues));
  return Result.succeed(signals.sort((x, y) => byCodeUnit(x.id, y.id)));
};

/** Decodes the parsed JSON of the signals file; the signals come back sorted by id. Never throws. */
export const decodeSignalsFile = (
  input: unknown,
): Result.Result<ReadonlyArray<StoredSignal>, StateError> => {
  try {
    return decodeFile(input);
  } catch {
    // Not the output of JSON.parse (a revoked proxy, a throwing getter). The thrown value may
    // hold input text, so nothing from it is kept.
    return Result.fail(notAnObject());
  }
};
