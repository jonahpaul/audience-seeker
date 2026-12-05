// Criterion 1 of docs/decisions/0004: canonical JSON text. The seeded round-trip and
// key-order properties are in tests/property/state.property.test.ts.
import { describe, expect, it } from '@effect/vitest';

import { encodeCanonical } from '../../src/domain/canonical.js';

/** Runs the encoder and returns its text, seen as unknown while the module is missing. */
const encode = (value: unknown): unknown => encodeCanonical(value);

describe('encodeCanonical layout (criterion 1)', () => {
  it('writes a nested value with keys out of order as the hand-written text', () => {
    const value = {
      zeta: 1,
      alpha: { b: [3, { y: true, x: null }], a: 'text "quoted"\n' },
      mid: {},
      Beta: [],
      num: -2.5,
    };
    // Keys ascend by code unit at every depth ('B' < 'a'); the array keeps its order.
    const expected = [
      '{',
      '  "Beta": [],',
      '  "alpha": {',
      '    "a": "text \\"quoted\\"\\n",',
      '    "b": [',
      '      3,',
      '      {',
      '        "x": null,',
      '        "y": true',
      '      }',
      '    ]',
      '  },',
      '  "mid": {},',
      '  "num": -2.5,',
      '  "zeta": 1',
      '}',
      '',
    ].join('\n');
    expect(encode(value)).toBe(expected);
  });

  it('sorts keys by UTF-16 code unit, not by number, locale or code point', () => {
    // Code units: '10' 0x31 < '9' 0x39 < 'B' 0x42 < '_' 0x5F < 'a' < 'b' < 'é' 0xE9
    // < U+1F30A (high surrogate 0xD83C) < U+FB01 (0xFB01). By code point U+FB01 would come
    // before U+1F30A; object iteration would put '9' before '10'.
    const value = {
      b: 6,
      '\u{FB01}': 9,
      a: 5,
      '\u{1F30A}': 8,
      _: 4,
      é: 7,
      B: 3,
      9: 2,
      10: 1,
    };
    const expected = [
      '{',
      '  "10": 1,',
      '  "9": 2,',
      '  "B": 3,',
      '  "_": 4,',
      '  "a": 5,',
      '  "b": 6,',
      '  "é": 7,',
      '  "\u{1F30A}": 8,',
      '  "\u{FB01}": 9',
      '}',
      '',
    ].join('\n');
    expect(encode(value)).toBe(expected);
  });

  it('gives equal text for equal values whatever the key order', () => {
    const first = { a: 1, b: { c: [{ d: 1, e: 2 }], f: 'x' }, g: null };
    const second = { g: null, b: { f: 'x', c: [{ e: 2, d: 1 }] }, a: 1 };
    expect(encode(first)).toBe(encode(second));
  });

  it('keeps array order: different orders give different text', () => {
    expect(encode([1, 2])).not.toBe(encode([2, 1]));
  });

  it('writes top-level scalars and empty containers on one line, ending in one line feed', () => {
    expect(encode(null)).toBe('null\n');
    expect(encode(true)).toBe('true\n');
    expect(encode(0)).toBe('0\n');
    expect(encode('Mara Quill')).toBe('"Mara Quill"\n');
    expect(encode([])).toBe('[]\n');
    expect(encode({})).toBe('{}\n');
  });

  const STRINGS: ReadonlyArray<readonly [string, string]> = [
    ['quotes and backslash', 'a "b" \\ c'],
    ['line feed, carriage return and tab', 'one\ntwo\rthree\tfour'],
    ['a control character', 'bell\u{7}here'],
    ['markup', '</script><b>Lantern Hall</b>'],
    ['line and paragraph separators', 'a\u{2028}b\u{2029}c'],
    ['an unpaired surrogate', 'x\u{D800}y'],
    ['non-ASCII text', 'Café … 🌊'],
  ];
  for (const [name, text] of STRINGS) {
    it(`writes a string with ${name} as JSON.stringify does`, () => {
      expect(encode({ s: text })).toBe(`{\n  "s": ${JSON.stringify(text)}\n}\n`);
      expect(encode(text)).toBe(`${JSON.stringify(text)}\n`);
    });
  }

  it('has no carriage return and no trailing space on any line', () => {
    const text = encode({ a: [1, { b: ' spaced ' }], c: '' });
    expect(typeof text).toBe('string');
    const lines = String(text).split('\n');
    expect(lines.at(-1)).toBe('');
    expect(lines.at(-2)).toBe('}');
    for (const line of lines) {
      expect(line).not.toMatch(/[ \t\r]$/);
    }
  });
});

describe('encodeCanonical rejects what JSON cannot represent (criterion 1)', () => {
  const plantedSymbol = Symbol('plantedSymbolNote');
  const plantedFunction = function plantedFunctionName(): string {
    return 'plantedFunctionBody';
  };
  const plantedBigint = 987654321987654321n;
  const CASES: ReadonlyArray<readonly [string, unknown]> = [
    ['undefined', undefined],
    ['a function', plantedFunction],
    ['a symbol', plantedSymbol],
    ['a bigint', plantedBigint],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a key whose value is undefined', { kept: 'plantedSiblingValue', gone: undefined }],
    ['undefined inside an array', ['plantedSiblingValue', undefined]],
    ['a function deep inside', { a: { b: [1, { c: plantedFunction }] } }],
    ['a bigint deep inside', { a: [{ b: plantedBigint }], s: 'plantedSiblingValue' }],
    ['a symbol inside an array', [plantedSymbol]],
    ['NaN deep inside', { a: { b: [0, Number.NaN] }, s: 'plantedSiblingValue' }],
    ['Infinity as a value', { n: Number.POSITIVE_INFINITY }],
  ];
  const NEEDLES = [
    'plantedSymbolNote',
    'plantedFunctionName',
    'plantedFunctionBody',
    '987654321',
    'plantedSiblingValue',
  ];

  for (const [name, value] of CASES) {
    it(`throws a TypeError for ${name}, naming no value`, () => {
      let thrown: unknown = undefined;
      try {
        encodeCanonical(value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(TypeError);
      const message = thrown instanceof Error ? thrown.message : '';
      for (const needle of NEEDLES) {
        expect(message.includes(needle), 'the message repeats a value').toBe(false);
      }
    });
  }
});
