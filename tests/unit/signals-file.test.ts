// Criterion 3 of docs/decisions/0021: the signals file, state/signals.json (encodeSignalsFile and
// decodeSignalsFile). The note says what the file holds (StoredSignal), that it is canonical,
// sorted by id and refused when a rule breaks; it does not write out the layout. The tests read
// it as 0017 writes the events file and 0004 the evidence file: one object
// `{ "signals": [...], "version": 1 }`, keys sorted, two-space indentation, every non-empty array
// one element per line, a final line feed; each entry has the keys attributed, content_hash, id,
// livestream, notice and wording (content_hash added after the review: 64 lower-case hex
// characters). The error is 0004's StateError, with paths such as `signals[1].id` and the codes of
// tests/support/state-checks.ts; a repeated id is `duplicate_id` on the later entry, as in the
// events file.
//
// Every value is invented.
import { describe, expect, it } from '@effect/vitest';

import {
  decodeSignalsFile,
  encodeSignalsFile,
  type StoredSignal,
} from '../../src/domain/signals.js';
import { expectNoEcho, failureOf, successOf } from '../support/config-checks.js';
import { expectWellFormedStateError, plainIssues } from '../support/state-checks.js';

const ID_A = 'ev-0a1b2c3d4e5f60718293a4b5';
const ID_B = 'ev-5c6d7e8f9a0b1c2d3e4f5a6b';
const ID_C = 'ev-f00000000000000000000001';

const HASH_A = '0123456789abcdef'.repeat(4);
const HASH_B = 'f'.repeat(64);
const HASH_C = 'a1'.repeat(32);

const A: StoredSignal = {
  id: ID_A,
  contentHash: HASH_A,
  wording: 'plain',
  attributed: true,
  livestream: false,
  notice: null,
};
const B: StoredSignal = {
  id: ID_B,
  contentHash: HASH_B,
  wording: 'hedged',
  attributed: false,
  livestream: true,
  notice: 'postponed',
};
const C: StoredSignal = {
  id: ID_C,
  contentHash: HASH_C,
  wording: 'hypothetical',
  attributed: false,
  livestream: false,
  notice: 'cancelled',
};

/** The bytes of a file holding A, B and C, written out by hand. */
const FILE_TEXT = [
  '{',
  '  "signals": [',
  '    {',
  '      "attributed": true,',
  `      "content_hash": "${HASH_A}",`,
  `      "id": "${ID_A}",`,
  '      "livestream": false,',
  '      "notice": null,',
  '      "wording": "plain"',
  '    },',
  '    {',
  '      "attributed": false,',
  `      "content_hash": "${HASH_B}",`,
  `      "id": "${ID_B}",`,
  '      "livestream": true,',
  '      "notice": "postponed",',
  '      "wording": "hedged"',
  '    },',
  '    {',
  '      "attributed": false,',
  `      "content_hash": "${HASH_C}",`,
  `      "id": "${ID_C}",`,
  '      "livestream": false,',
  '      "notice": "cancelled",',
  '      "wording": "hypothetical"',
  '    }',
  '  ],',
  '  "version": 1',
  '}',
  '',
].join('\n');

const EMPTY_TEXT = '{\n  "signals": [],\n  "version": 1\n}\n';

/** The keys of an entry in the file. */
const FILE_KEYS: ReadonlyArray<string> = [
  'attributed',
  'content_hash',
  'id',
  'livestream',
  'notice',
  'wording',
];
/** The keys of a decoded StoredSignal. */
const SIGNAL_KEYS: ReadonlyArray<string> = [
  'attributed',
  'contentHash',
  'id',
  'livestream',
  'notice',
  'wording',
];

const INDEX = '(?:0|[1-9][0-9]*)';
const SIGNALS_PATH = new RegExp(
  `^(?:|signals|version|<unknown>|signals\\[${INDEX}\\](?:\\.(?:${[...FILE_KEYS, '<unknown>'].join('|')}))?)$`,
);

const encode = (signals: ReadonlyArray<StoredSignal>): unknown => encodeSignalsFile(signals);
const decodeOk = (input: unknown): ReadonlyArray<StoredSignal> =>
  successOf(decodeSignalsFile(input));

type Raw = Readonly<Record<string, unknown>>;
const OMIT = Symbol('omit');

const patched = (base: Raw, patch: Raw): Record<string, unknown> =>
  Object.fromEntries([
    ...Object.entries(base).filter(([key]) => !Object.hasOwn(patch, key)),
    ...Object.entries(patch).filter(([, value]) => value !== OMIT),
  ]);

const rawOf = (signal: StoredSignal): Raw => ({
  attributed: signal.attributed,
  content_hash: signal.contentHash,
  id: signal.id,
  livestream: signal.livestream,
  notice: signal.notice,
  wording: signal.wording,
});

/** A parsed file of A and B, with a patch on signals[1] (B) and on the top level. */
const fileWith = (patch: Raw = {}, top: Raw = {}): Record<string, unknown> =>
  patched({ signals: [rawOf(A), patched(rawOf(B), patch)], version: 1 }, top);

const expectRejected = (input: unknown, issues: ReadonlyArray<{ path: string; code: string }>) => {
  const error = failureOf(decodeSignalsFile(input));
  expectWellFormedStateError(error, SIGNALS_PATH);
  expect(plainIssues(error)).toEqual(issues);
};

const expectRejectedAmong = (
  input: unknown,
  paths: ReadonlyArray<string>,
  codes: ReadonlyArray<string>,
) => {
  const error = failureOf(decodeSignalsFile(input));
  expectWellFormedStateError(error, SIGNALS_PATH);
  for (const issue of plainIssues(error)) {
    expect(paths, `path ${issue.path}`).toContain(issue.path);
    expect(codes, `code ${issue.code}`).toContain(issue.code);
  }
};

describe('encodeSignalsFile: canonical bytes, sorted by id (criterion 3)', () => {
  it('writes the three signals given out of order as the hand-written text', () => {
    expect(encode([C, A, B])).toBe(FILE_TEXT);
  });

  it('gives the same text for every order of the list', () => {
    for (const order of [
      [A, B, C],
      [B, C, A],
      [C, B, A],
      [B, A, C],
    ]) {
      expect(encode(order)).toBe(FILE_TEXT);
    }
  });

  it('writes an empty list as an empty file of version 1', () => {
    expect(encode([])).toBe(EMPTY_TEXT);
  });

  it('holds nothing but the six fields of each signal', () => {
    const parsed: unknown = JSON.parse(String(encode([A])));
    expect(parsed).toEqual({ signals: [rawOf(A)], version: 1 });
  });
});

describe('decodeSignalsFile (criterion 3)', () => {
  it('gives the signals back, sorted by id, with exactly the six keys', () => {
    const decoded = decodeOk(JSON.parse(FILE_TEXT));
    expect(decoded).toEqual([A, B, C]);
    for (const signal of decoded) expect(Object.keys(signal).sort()).toEqual(SIGNAL_KEYS);
  });

  it('accepts the signals in any order, and encoding sorts them', () => {
    const decoded = decodeOk({ signals: [rawOf(C), rawOf(A), rawOf(B)], version: 1 });
    expect(new Set(decoded.map((signal) => signal.id))).toEqual(new Set([ID_A, ID_B, ID_C]));
    expect(encode(decoded)).toBe(FILE_TEXT);
  });

  it('accepts an empty list', () => {
    expect(decodeOk({ signals: [], version: 1 })).toEqual([]);
  });

  it('round trip: decode then encode gives the same bytes; encode then decode equal signals', () => {
    expect(encode(decodeOk(JSON.parse(FILE_TEXT)))).toBe(FILE_TEXT);
    expect(encode(decodeOk(JSON.parse(EMPTY_TEXT)))).toBe(EMPTY_TEXT);
    expect(decodeOk(JSON.parse(String(encode([B, C, A]))))).toEqual([A, B, C]);
  });

  for (const input of [null, [], 'plantedTopLevelText', 1]) {
    it(`refuses ${JSON.stringify(input)} at the root: wrong_type`, () => {
      expectRejected(input, [{ path: '', code: 'wrong_type' }]);
    });
  }

  const TOP: ReadonlyArray<readonly [string, Raw, string, string]> = [
    ['an unknown key', { plantedTopKey: 'plantedTopValue' }, '<unknown>', 'unknown_key'],
    ['no version', { version: OMIT }, 'version', 'missing'],
    ['version 2', { version: 2 }, 'version', 'invalid_value'],
    ['version 0', { version: 0 }, 'version', 'invalid_value'],
    ['version as text', { version: '1' }, 'version', 'wrong_type'],
    ['no signals', { signals: OMIT }, 'signals', 'missing'],
    ['signals as an object', { signals: {} }, 'signals', 'wrong_type'],
    ['signals as text', { signals: 'plantedSignalsText' }, 'signals', 'wrong_type'],
  ];
  for (const [label, patch, path, code] of TOP) {
    it(`refuses ${label}: ${path} ${code}`, () => {
      expectRejected(fileWith({}, patch), [{ path, code }]);
    });
  }

  it('refuses an entry that is not an object', () => {
    for (const bad of ['plantedEntryText', null, 7, []]) {
      expectRejected({ signals: [rawOf(A), bad], version: 1 }, [
        { path: 'signals[1]', code: 'wrong_type' },
      ]);
    }
  });

  it('refuses the camel-case key in the file: contentHash is not a file key', () => {
    const input = fileWith({ content_hash: OMIT, contentHash: HASH_B });
    expectRejected(input, [
      { path: 'signals[1].<unknown>', code: 'unknown_key' },
      { path: 'signals[1].content_hash', code: 'missing' },
    ]);
  });

  it('refuses an unknown key in an entry, and does not repeat it', () => {
    const input = fileWith({ plantedSignalKey: 'plantedSignalValue' });
    expectRejected(input, [{ path: 'signals[1].<unknown>', code: 'unknown_key' }]);
    expectNoEcho(failureOf(decodeSignalsFile(input)), ['plantedSignalKey', 'plantedSignalValue']);
  });

  for (const key of FILE_KEYS) {
    it(`refuses an entry without ${key}`, () => {
      expectRejected(fileWith({ [key]: OMIT }), [{ path: `signals[1].${key}`, code: 'missing' }]);
    });
  }

  const VALUES: ReadonlyArray<readonly [string, string, Raw, string]> = [
    ['id', 'a number', { id: 7 }, 'wrong_type'],
    ['id', 'null', { id: null }, 'wrong_type'],
    ['id', 'an event id', { id: 'evt-5c6d7e8f9a0b1c2d3e4f5a6b' }, 'invalid_value'],
    ['id', 'too short', { id: 'ev-5c6d7e8f' }, 'invalid_value'],
    ['id', 'too long', { id: `${ID_B}0` }, 'invalid_value'],
    ['id', 'upper case', { id: 'ev-5C6D7E8F9A0B1C2D3E4F5A6B' }, 'invalid_value'],
    ['id', 'not hex', { id: 'ev-5c6d7e8f9a0b1c2d3e4f5a6g' }, 'invalid_value'],
    ['id', 'empty', { id: '' }, 'invalid_value'],
    ['wording', 'outside the set', { wording: 'plantedWording' }, 'invalid_value'],
    ['wording', 'in another case', { wording: 'Plain' }, 'invalid_value'],
    ['wording', 'null', { wording: null }, 'wrong_type'],
    ['attributed', 'text', { attributed: 'yes' }, 'wrong_type'],
    ['attributed', 'null', { attributed: null }, 'wrong_type'],
    ['livestream', 'a number', { livestream: 1 }, 'wrong_type'],
    ['notice', 'outside the set', { notice: 'delayed' }, 'invalid_value'],
    ['notice', 'a boolean', { notice: false }, 'wrong_type'],
    ['content_hash', 'a number', { content_hash: 7 }, 'wrong_type'],
    ['content_hash', 'null', { content_hash: null }, 'wrong_type'],
    ['content_hash', 'empty', { content_hash: '' }, 'invalid_value'],
    ['content_hash', '63 characters', { content_hash: 'a'.repeat(63) }, 'invalid_value'],
    ['content_hash', '65 characters', { content_hash: 'a'.repeat(65) }, 'invalid_value'],
    ['content_hash', 'upper case', { content_hash: 'A'.repeat(64) }, 'invalid_value'],
    ['content_hash', 'not hex', { content_hash: `${'a'.repeat(63)}g` }, 'invalid_value'],
    [
      'content_hash',
      'with a prefix',
      { content_hash: `sha256:${'a'.repeat(57)}` },
      'invalid_value',
    ],
  ];
  for (const [key, label, patch, code] of VALUES) {
    it(`refuses ${key} ${label}: ${code}`, () => {
      expectRejected(fileWith(patch), [{ path: `signals[1].${key}`, code }]);
    });
  }

  it('does not repeat a planted wording or id', () => {
    const input = fileWith({ wording: 'plantedWordingValue', id: 'plantedIdentifierValue' });
    expectNoEcho(failureOf(decodeSignalsFile(input)), [
      'plantedWordingValue',
      'plantedIdentifierValue',
    ]);
  });

  it('refuses a repeated id: duplicate_id on the later entry', () => {
    expectRejected(fileWith({ id: ID_A }), [{ path: 'signals[1].id', code: 'duplicate_id' }]);
  });

  it('refuses a repeated id given out of order too', () => {
    const input = { signals: [rawOf(B), rawOf(A), rawOf(B)], version: 1 };
    expectRejectedAmong(input, ['signals[0].id', 'signals[2].id'], ['duplicate_id']);
  });

  it('reports every issue, sorted by path then code', () => {
    const input = {
      signals: [patched(rawOf(A), { wording: 'loud' }), patched(rawOf(B), { notice: 1 })],
      version: 3,
    };
    expectRejected(input, [
      { path: 'signals[0].wording', code: 'invalid_value' },
      { path: 'signals[1].notice', code: 'wrong_type' },
      { path: 'version', code: 'invalid_value' },
    ]);
  });
});
