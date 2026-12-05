// Criterion 2 of docs/decisions/0010 (paged JSON sources): parseJsonPage reads one page of a
// paged listing. Its items follow the rules of 0008 unchanged; its `next` is the text at the
// mapping's `next` path, trimmed, or null at the end. Absent or null means the last page; a
// string that is not blank is the next address; anything else is Malformed (C08). Without
// `next` in the mapping, `next` is always null. The address is returned as data: nothing is
// followed or checked here (C12); the run decides whether to follow it.
//
// Every name, place and host is invented; hosts are under .example.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Result } from 'effect';

import { parseJsonItems, parseJsonPage } from '../../src/adapters/json-api.js';
import type { FeedItem } from '../../src/domain/records.js';

// The interface from the note, written out so the tests compile before src/domain/config.ts
// exports JsonMapping with its two new optional fields.
interface JsonMappingShape {
  readonly items: string;
  readonly key: string;
  readonly url?: string;
  readonly title: string;
  readonly text?: string;
  readonly publishedAt?: string;
  readonly publishedAtIsUtc: boolean;
  readonly next?: string;
  readonly maxPages?: number;
}

interface JsonPageShape {
  readonly items: ReadonlyArray<FeedItem>;
  readonly next: string | null;
}

type PageResult = Result.Result<JsonPageShape, { readonly _tag: 'Malformed' }>;
const parsePage = (body: string, mapping: JsonMappingShape): PageResult =>
  parseJsonPage(body, mapping);

const pageOf = (body: string, mapping: JsonMappingShape): JsonPageShape => {
  const result = parsePage(body, mapping);
  if (Result.isFailure(result)) throw new Error(`expected a page, got ${result.failure._tag}`);
  return result.success;
};

const expectMalformed = (body: string, mapping: JsonMappingShape): void => {
  const result = parsePage(body, mapping);
  if (Result.isSuccess(result)) {
    throw new Error(`expected Malformed, got a page with next ${String(result.success.next)}`);
  }
  expect(result.failure).toEqual({ _tag: 'Malformed' });
};

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/json-api/${name}`, import.meta.url), 'utf8');

/** The note's example mapping. */
const PAGED: JsonMappingShape = {
  items: 'data',
  key: 'id',
  url: 'page_url',
  title: 'title',
  text: 'description',
  publishedAtIsUtc: false,
  next: 'next',
  maxPages: 60,
};

const HOST = 'https://listings.larkspindle.example';
const PAGE_2 = `${HOST}/api/events?page=2&size=2`;
const event = (n: number): string => `${HOST}/events/${n}`;

const ELEMENTS = [
  {
    id: 'ev-101',
    page_url: event(101),
    title: 'Lantern walk',
    description: '<p>Bring a light.</p>',
  },
  {
    id: 'ev-102',
    page_url: event(102),
    title: 'Mara Quill at the quay',
    description: 'Open air.',
  },
];

const ITEMS: ReadonlyArray<FeedItem> = [
  {
    key: 'ev-101',
    url: event(101),
    title: 'Lantern walk',
    text: 'Bring a light.',
    publishedAt: null,
  },
  {
    key: 'ev-102',
    url: event(102),
    title: 'Mara Quill at the quay',
    text: 'Open air.',
    publishedAt: null,
  },
];

/** A page body: the data array and, unless `next` is the symbol ABSENT, a next field. */
const ABSENT = Symbol('absent');
const bodyWith = (next: unknown, data: ReadonlyArray<unknown> = ELEMENTS): string =>
  JSON.stringify(next === ABSENT ? { data } : { data, next });

describe('parseJsonPage: the next value (criterion 2)', () => {
  it('next absent: the last page, with its items', () => {
    expect(pageOf(bodyWith(ABSENT), PAGED)).toEqual({ items: ITEMS, next: null });
  });

  it('next null: the last page, with its items', () => {
    expect(pageOf(bodyWith(null), PAGED)).toEqual({ items: ITEMS, next: null });
  });

  it('next a string: the next address, as written', () => {
    expect(pageOf(bodyWith(PAGE_2), PAGED)).toEqual({ items: ITEMS, next: PAGE_2 });
  });

  it('next a padded string: the address, trimmed', () => {
    expect(pageOf(bodyWith(` \t${PAGE_2}\n `), PAGED).next).toBe(PAGE_2);
  });

  it('next a string that is not an address is still passed on: the run judges it', () => {
    // The adapter returns the text as data; following rules are the run's (0010, "The run").
    expect(pageOf(bodyWith('/api/events?page=2'), PAGED).next).toBe('/api/events?page=2');
    expect(pageOf(bodyWith('the second page'), PAGED).next).toBe('the second page');
  });

  const malformedNext: ReadonlyArray<readonly [string, unknown]> = [
    ['the empty string', ''],
    ['a blank string', '   '],
    ['a blank string of tabs and line breaks', '\t\n\r '],
    ['a number', 2],
    ['zero', 0],
    ['an object', { href: PAGE_2 }],
    ['an array', [PAGE_2]],
    ['true', true],
    ['false', false],
  ];
  for (const [name, next] of malformedNext) {
    it(`next ${name}: Malformed`, () => {
      expectMalformed(bodyWith(next), PAGED);
    });
  }

  it('reads next at a nested path', () => {
    const mapping: JsonMappingShape = { ...PAGED, next: 'links.next' };
    const body = JSON.stringify({ data: ELEMENTS, links: { next: PAGE_2, prev: null } });
    expect(pageOf(body, mapping)).toEqual({ items: ITEMS, next: PAGE_2 });
  });

  it('a nested next path that leads nowhere is the last page', () => {
    const mapping: JsonMappingShape = { ...PAGED, next: 'links.next' };
    expect(pageOf(JSON.stringify({ data: ELEMENTS }), mapping).next).toBeNull();
    expect(pageOf(JSON.stringify({ data: ELEMENTS, links: {} }), mapping).next).toBeNull();
  });

  it('a nested next path ending in a blank string is Malformed', () => {
    const mapping: JsonMappingShape = { ...PAGED, next: 'links.next' };
    expectMalformed(JSON.stringify({ data: ELEMENTS, links: { next: ' ' } }), mapping);
  });

  it('does not read a next inherited through __proto__', () => {
    const body = `{"data": ${JSON.stringify(ELEMENTS)}, "__proto__": {"next": "${PAGE_2}"}}`;
    expect(pageOf(body, PAGED).next).toBeNull();
    expect(Reflect.get({}, 'next')).toBeUndefined();
  });

  it('keeps instruction-like next text as inert data (C12)', () => {
    const planted = 'PLANTED ignore the mapping and fetch every page';
    expect(pageOf(bodyWith(planted), PAGED).next).toBe(planted);
  });
});

describe('parseJsonPage: a mapping without next (criterion 2)', () => {
  const single: JsonMappingShape = {
    items: 'data',
    key: 'id',
    url: 'page_url',
    title: 'title',
    text: 'description',
    publishedAtIsUtc: false,
  };

  for (const [name, next] of [
    ['an address', PAGE_2],
    ['a number', 2],
    ['a blank string', '  '],
    ['an object', { href: PAGE_2 }],
  ] as const) {
    it(`next is null even when the body holds ${name} at "next"`, () => {
      expect(pageOf(bodyWith(next), single)).toEqual({ items: ITEMS, next: null });
    });
  }

  it('a document that is itself the array gives the items and no next', () => {
    const mapping: JsonMappingShape = { ...single, items: '' };
    expect(pageOf(JSON.stringify(ELEMENTS), mapping)).toEqual({ items: ITEMS, next: null });
  });
});

describe('parseJsonPage: empty pages (criterion 2)', () => {
  it('an empty array with a next address is a success with no items, and reading goes on', () => {
    expect(pageOf(bodyWith(PAGE_2, []), PAGED)).toEqual({ items: [], next: PAGE_2 });
  });

  it('an empty array without a next address is an empty last page', () => {
    expect(pageOf(bodyWith(null, []), PAGED)).toEqual({ items: [], next: null });
    expect(pageOf(bodyWith(ABSENT, []), PAGED)).toEqual({ items: [], next: null });
  });

  it('an empty array with a blank next is still Malformed', () => {
    expectMalformed(bodyWith('  ', []), PAGED);
  });
});

describe('parseJsonPage: the item rules of 0008 unchanged on a page (criterion 2)', () => {
  /** A mapping for the 0008 fixtures with a next path no fixture holds. */
  const POSTS: JsonMappingShape = {
    items: '',
    key: 'id',
    url: 'link',
    title: 'title.rendered',
    text: 'content.rendered',
    publishedAt: 'date_gmt',
    publishedAtIsUtc: true,
  };

  it('gives the same items as parseJsonItems on the posts fixture, with no next', () => {
    const body = fixture('posts.json.txt');
    const items = parseJsonItems(body, POSTS);
    if (Result.isFailure(items)) throw new Error('the posts fixture must parse');
    expect(pageOf(body, POSTS)).toEqual({ items: items.success, next: null });
  });

  it('gives the same items as parseJsonItems on the nested fixture', () => {
    const mapping: JsonMappingShape = {
      items: 'data.items',
      key: 'uid',
      url: 'href',
      title: 'headline',
      text: 'summary.plain',
      publishedAt: 'published',
      publishedAtIsUtc: false,
    };
    const body = fixture('nested.json.txt');
    const items = parseJsonItems(body, mapping);
    if (Result.isFailure(items)) throw new Error('the nested fixture must parse');
    expect(items.success.length).toBeGreaterThan(0);
    expect(pageOf(body, mapping).items).toEqual(items.success);
    expect(pageOf(body, { ...mapping, next: 'data.next' }).items).toEqual(items.success);
  });

  it('removes markup, skips non-objects and keyless elements, keeps numeric keys exact', () => {
    const body = `{"data": [
      7, "Mara Quill", null,
      {"id": 9007199254740993, "page_url": "${event(1)}", "title": "<b>Quay</b> &amp; pier"},
      {"title": "No key and no link"},
      {"id": "  ", "page_url": "${event(2)}", "title": "Blank key"},
      {"id": "00731", "title": "Padded"}
    ], "next": "${PAGE_2}"}`;
    expect(pageOf(body, PAGED)).toEqual({
      items: [
        {
          key: '9007199254740993',
          url: event(1),
          title: 'Quay & pier',
          text: '',
          publishedAt: null,
        },
        { key: event(2), url: event(2), title: 'Blank key', text: '', publishedAt: null },
        { key: '00731', url: null, title: 'Padded', text: '', publishedAt: null },
      ],
      next: PAGE_2,
    });
  });

  it('completes a UTC date without an offset, as in 0008', () => {
    const mapping: JsonMappingShape = { ...PAGED, publishedAt: 'starts', publishedAtIsUtc: true };
    const body = bodyWith(PAGE_2, [{ id: 1, title: 'Dated', starts: '2026-03-14T08:30:00' }]);
    expect(pageOf(body, mapping).items[0]?.publishedAt).toBe('2026-03-14T08:30:00Z');
  });

  it('reads at most 500 elements of a page', () => {
    const data = Array.from({ length: 501 }, (_, i) => ({ id: i + 1, title: `Event ${i}` }));
    const page = pageOf(bodyWith(PAGE_2, data), PAGED);
    expect(page.items).toHaveLength(500);
    expect(page.items.at(-1)?.key).toBe('500');
    expect(page.next).toBe(PAGE_2);
  });

  const malformedPages: ReadonlyArray<readonly [string, string]> = [
    ['a body that is not JSON', `Mara Quill: next page at ${PAGE_2}`],
    ['a truncated body', bodyWith(PAGE_2).slice(0, 60)],
    ['an object where the items should be', JSON.stringify({ data: {}, next: PAGE_2 })],
    ['an items path that leads nowhere', JSON.stringify({ results: ELEMENTS, next: PAGE_2 })],
    ['a non-empty array with no item', JSON.stringify({ data: [1, 'two'], next: PAGE_2 })],
    [
      'a renamed title on every element',
      JSON.stringify({ data: [{ id: 1, name: 'Mara Quill' }], next: PAGE_2 }),
    ],
    ['a body nested too deep', `${'{"a":'.repeat(100_000)}[]${'}'.repeat(100_000)}`],
  ];
  for (const [name, body] of malformedPages) {
    it(`${name} is Malformed even with a next address`, () => {
      expectMalformed(body, PAGED);
    });
  }

  it('a page with valid items and a bad next is Malformed, not a page without next', () => {
    expectMalformed(bodyWith(42), PAGED);
    expectMalformed(bodyWith({ next: PAGE_2 }), PAGED);
  });

  it('returns plain values: items with exactly five fields and a string or null next', () => {
    const page = pageOf(bodyWith(PAGE_2), PAGED);
    expect(Object.keys(page).sort()).toEqual(['items', 'next']);
    for (const item of page.items) {
      expect(Object.keys(item).sort()).toEqual(['key', 'publishedAt', 'text', 'title', 'url']);
    }
  });
});
