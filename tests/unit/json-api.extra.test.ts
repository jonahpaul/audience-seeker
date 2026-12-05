// Cases of docs/decisions/0008 that tests/unit/json-api.test.ts leaves open: the nesting limit,
// paths that name prototype properties in a hand-built mapping, the exact text of numeric keys,
// trimming, large bodies, and the json object of a source whose adapter did not decode.
//
// Since the rule that a non-empty array giving no item, or no title, is Malformed, every body
// meant as a success below carries at least one element with a string title.
//
// Every name, place and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import { Result } from 'effect';
import fc from 'fast-check';

import { parseJsonItems } from '../../src/adapters/json-api.js';
import type { JsonMapping } from '../../src/domain/config.js';
import type { FeedItem } from '../../src/domain/records.js';
import { decodeFailure } from '../support/config-checks.js';
import { pbtParams } from '../support/pbt.js';

const FLAT: JsonMapping = {
  items: '',
  key: 'id',
  url: 'link',
  title: 'title',
  text: 'text',
  publishedAt: 'date',
  publishedAtIsUtc: true,
};

const link = (n: string | number): string => `https://notes.quellmouth.example/n/${n}`;

const itemsOf = (body: string, mapping: JsonMapping = FLAT): ReadonlyArray<FeedItem> => {
  const result = parseJsonItems(body, mapping);
  if (Result.isFailure(result)) throw new Error(`expected items, got ${result.failure._tag}`);
  return result.success;
};

const isMalformed = (body: string, mapping: JsonMapping = FLAT): boolean => {
  const result = parseJsonItems(body, mapping);
  return Result.isFailure(result) && result.failure._tag === 'Malformed';
};

/** One element whose `extra` field holds `depth - 2` nested arrays: the body is `depth` deep. */
const nestedBody = (depth: number): string =>
  `[{"id": 1, "title": "Deep", "extra": ${'['.repeat(depth - 2)}${']'.repeat(depth - 2)}}]`;

describe('nesting', () => {
  it('reads a body nested 256 deep', () => {
    expect(itemsOf(nestedBody(256)).map((item) => item.key)).toEqual(['1']);
  });

  it('refuses a body nested 257 deep as Malformed, wherever the depth is', () => {
    expect(isMalformed(nestedBody(257))).toBe(true);
  });

  it('refuses a million levels of arrays as Malformed, not a crash', () => {
    const depth = 1_000_000;
    expect(isMalformed(`${'['.repeat(depth)}${']'.repeat(depth)}`)).toBe(true);
  });

  // `"a\\"` is the string a\ : its closing quote follows a backslash and still closes it. A scan
  // that took that quote as escaped would read the arrays after it as string content.
  const afterBackslash = (depth: number): string =>
    `[{"id": "a\\\\", "title": "T", "x": ${'['.repeat(depth)}${']'.repeat(depth)}}]`;

  it('counts the arrays after a string that ends in a backslash', () => {
    expect(isMalformed(afterBackslash(300))).toBe(true);
  });

  it('reads the same body at a legal depth', () => {
    expect(itemsOf(afterBackslash(10)).map((item) => item.key)).toEqual(['a\\']);
  });

  it('does not count brackets inside strings, escaped quotes included', () => {
    const brackets = '['.repeat(300) + '{'.repeat(300);
    const body = JSON.stringify([{ id: `k\\"${brackets}`, title: `"${brackets}` }]);
    const [item] = itemsOf(body);
    expect(item?.key).toBe(`k\\"${brackets}`);
    expect(item?.title).toBe(`"${brackets}`);
  });
});

describe('paths in a hand-built mapping never reach a prototype', () => {
  const body = JSON.stringify([{ link: link('own'), title: 'Own' }]);

  for (const path of [
    'constructor',
    'constructor.name',
    '__proto__',
    'toString',
    'hasOwnProperty',
  ]) {
    it(`a key path of ${path} finds nothing on an element without it and falls back to the link`, () => {
      const [item] = itemsOf(body, { ...FLAT, key: path });
      expect(item?.key).toBe(link('own'));
    });
  }

  it('a title path of constructor.name gives an empty title, not a function name', () => {
    // The second element has its own constructor.name, so the array has a title somewhere.
    const two = JSON.stringify([
      { link: link('own'), title: 'Own' },
      { link: link('named'), constructor: { name: 'Own name' } },
    ]);
    const items = itemsOf(two, { ...FLAT, title: 'constructor.name' });
    expect(items.map((item) => item.title)).toEqual(['', 'Own name']);
  });

  // Numbers are read through a private wrapper that holds `value` and `source`. A path must
  // never walk into it: only the second element, whose id is a real object, has those fields.
  for (const field of ['source', 'value']) {
    it(`a path of id.${field} does not walk into a number`, () => {
      const body = `[{"id": 5, "link": "${link('five')}", "title": "Five"},
        {"id": {"${field}": "own-${field}"}, "link": "${link('object')}"}]`;
      const path = `id.${field}`;
      const items = itemsOf(body, { ...FLAT, key: path, title: path });
      expect(items.map((item) => [item.key, item.title])).toEqual([
        [link('five'), ''],
        [`own-${field}`, `own-${field}`],
      ]);
    });
  }

  it('an items path of constructor on an object is Malformed', () => {
    expect(isMalformed('{"data": []}', { ...FLAT, items: 'constructor' })).toBe(true);
  });

  it('an own __proto__ property of the body is read as data and changes no prototype', () => {
    const own = `[{"__proto__": "k-own", "title": "Own"}]`;
    const [item] = itemsOf(own, { ...FLAT, key: '__proto__' });
    expect(item?.key).toBe('k-own');
    expect(Reflect.get({}, 'title')).toBeUndefined();
  });
});

describe('numeric values', () => {
  it('keeps a numeric key as the text written in the body', () => {
    const body =
      '[{"id": 1.50, "title": "A"}, {"id": 1E3}, {"id": -0}, {"id": 12345678901234567890123}]';
    expect(itemsOf(body).map((item) => item.key)).toEqual([
      '1.50',
      '1E3',
      '-0',
      '12345678901234567890123',
    ]);
  });

  it('falls back to the link for a key of -1e400', () => {
    const body = `[{"id": -1e400, "link": "${link('low')}", "title": "Low"}]`;
    expect(itemsOf(body).map((item) => item.key)).toEqual([link('low')]);
  });

  it('never takes a number as a url, title, text or date', () => {
    const body = '[{"id": 4, "link": 4, "title": 4, "text": 4, "date": 4}, {"id": 5, "title": ""}]';
    const [item] = itemsOf(body);
    expect(item).toEqual({ key: '4', url: null, title: '', text: '', publishedAt: null });
  });

  it('keeps any finite number literal exactly as written (property)', () => {
    const digit = (min: number) => fc.integer({ min, max: 9 }).map(String);
    const digits = (min: number, max: number) =>
      fc.array(digit(0), { minLength: min, maxLength: max }).map((list) => list.join(''));
    const literal = fc
      .tuple(
        fc.constantFrom('', '-'),
        fc.oneof(
          fc.constant('0'),
          fc.tuple(digit(1), digits(0, 30)).map(([a, b]) => a + b),
        ),
        fc.option(
          digits(1, 12).map((d) => `.${d}`),
          { nil: '' },
        ),
        fc.option(
          fc
            .tuple(fc.constantFrom('e', 'E'), fc.constantFrom('', '+', '-'), digits(1, 2))
            .map((parts) => parts.join('')),
          { nil: '' },
        ),
      )
      .map((parts) => parts.join(''));
    fc.assert(
      fc.property(literal, (text) => {
        const [item] = itemsOf(`[{"id": ${text}, "title": "N"}]`);
        expect(item?.key).toBe(text);
      }),
      pbtParams(),
    );
  });
});

describe('trimming', () => {
  it('trims White_Space from string keys and links, including no-break space and NEL', () => {
    const body = JSON.stringify([
      { id: '\u{A0} k-1 \u{85}', link: `\t${link(1)}\u{3000}`, title: 'T' },
      { id: ' ', link: ' \u{A0} ', title: 'Blank' },
    ]);
    expect(itemsOf(body)).toEqual([
      { key: 'k-1', url: link(1), title: 'T', text: '', publishedAt: null },
    ]);
  });

  it('passes a date with surrounding space on as written, without a Z', () => {
    const [item] = itemsOf(JSON.stringify([{ id: 1, title: 'D', date: ' 2026-03-14T08:30:00' }]));
    expect(item?.publishedAt).toBe(' 2026-03-14T08:30:00');
  });

  it('does not complete a date written with digits outside ASCII', () => {
    const date = '2026-03-14T08:30:0\u{0661}';
    const [item] = itemsOf(JSON.stringify([{ id: 1, title: 'D', date }]));
    expect(item?.publishedAt).toBe(date);
  });
});

describe('size', () => {
  it('reads the first 500 of 200,000 elements', () => {
    const element = (i: number): string => `{"id":${i},"title":"Post <b>${i}</b>"}`;
    const body = `[${Array.from({ length: 200_000 }, (_, i) => element(i)).join(',')}]`;
    const items = itemsOf(body);
    expect(items).toHaveLength(500);
    expect(items[499]).toEqual({
      key: '499',
      url: null,
      title: 'Post 499',
      text: '',
      publishedAt: null,
    });
  });
});

describe('arrays of arbitrary JSON values, and arbitrary text (property)', () => {
  const values = fc.array(fc.jsonValue({ maxDepth: 4 }), { maxLength: 30 });

  it('with one element that has a key and a title, gives well-formed items including it', () => {
    const scenario = fc.record({
      others: values,
      at: fc.nat({ max: 30 }),
      id: fc.integer({ min: 1, max: 1_000_000 }),
      title: fc.string({ maxLength: 20 }),
    });
    fc.assert(
      fc.property(scenario, ({ others, at, id, title }) => {
        const elements = [...others];
        elements.splice(Math.min(at, elements.length), 0, { id, title });
        const items = itemsOf(JSON.stringify(elements));
        expect(items.length).toBeLessThanOrEqual(elements.length);
        expect(items.map((item) => item.key)).toContain(String(id));
        for (const item of items) {
          expect(Object.keys(item).sort()).toEqual(['key', 'publishedAt', 'text', 'title', 'url']);
          expect(item.key).not.toBe('');
        }
      }),
      pbtParams(),
    );
  });

  it('with no title field on any element, is Malformed unless the array is empty', () => {
    const withoutTitle = (value: unknown): unknown =>
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'title'))
        : value;
    fc.assert(
      fc.property(values, (raw) => {
        const elements = raw.map(withoutTitle);
        const result = parseJsonItems(JSON.stringify(elements), FLAT);
        if (elements.length === 0) expect(result).toEqual(Result.succeed([]));
        else expect(Result.isFailure(result)).toBe(true);
      }),
      pbtParams(),
    );
  });

  it('arbitrary text never throws', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        expect(() => parseJsonItems(text, FLAT)).not.toThrow();
      }),
      pbtParams(),
    );
  });
});

describe('the json object of a source whose adapter did not decode', () => {
  it('is still checked, and both faults are reported', () => {
    const error = decodeFailure({
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [
        {
          id: 'src-001',
          status: 'active',
          adapter: 'json_api',
          url: 'https://office.harborvale.example/api/posts',
          cadence_minutes: 30,
          authority: 'official_office',
          role_titles_apply: true,
          json: { items: '', key: 'id', title: 'title..rendered' },
        },
      ],
    });
    expect(error.issues).toEqual([
      { path: 'sources[0].adapter', code: 'invalid_value' },
      { path: 'sources[0].json.title', code: 'invalid_value' },
    ]);
  });

  it('is not required when it is absent', () => {
    const error = decodeFailure({
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [
        {
          id: 'src-001',
          status: 'active',
          url: 'https://office.harborvale.example/api/posts',
          cadence_minutes: 30,
          authority: 'official_office',
          role_titles_apply: true,
        },
      ],
    });
    expect(error.issues).toEqual([{ path: 'sources[0].adapter', code: 'missing' }]);
  });
});
