// Criterion 1 of docs/decisions/0010 (paged JSON sources): the optional `next` and `max_pages`
// keys of a json-api source's json object (extends 0008). They come together or not at all;
// `next` is a path with the rules of the other paths and never empty; `max_pages` is an integer
// from 2 to 100; and a source whose address is not https may not name `next`.
// Every host is under .example; every name is invented.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import type { ConfigIssue, ConfigIssueCode, Source } from '../../src/domain/config.js';
import {
  decodeFailure,
  decodeSuccess,
  expectWellFormedConfigError,
  isRecord,
} from '../support/config-checks.js';

type Raw = Readonly<Record<string, unknown>>;

const PAGED_JSON: Raw = {
  items: 'data',
  key: 'id',
  url: 'page_url',
  title: 'title',
  text: 'description',
  next: 'next',
  max_pages: 60,
};

/** The note's example mapping on an invented events listing. */
const EVENTS: Raw = {
  id: 'src-events',
  status: 'active',
  adapter: 'json-api',
  url: 'https://listings.larkspindle.example/api/events?page=1',
  cadence_minutes: 60,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  json: PAGED_JSON,
};

const FEED: Raw = {
  id: 'src-001',
  status: 'active',
  adapter: 'feed',
  url: 'https://news.larkspindle.example/feed.xml',
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

/** A file with the feed source first and the paged source second (sources[1]). */
const fileWith = (events: Raw = EVENTS): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [FEED, events],
});

const without = (raw: Raw, key: string): Raw =>
  Object.fromEntries(Object.entries(raw).filter(([name]) => name !== key));

/** The paged source with its json object patched; a value of undefined removes the key. */
const withJson = (patch: Raw): Raw => {
  const json = Object.entries(patch).reduce<Raw>(
    (acc, [key, value]) => (value === undefined ? without(acc, key) : { ...acc, [key]: value }),
    PAGED_JSON,
  );
  return { ...EVENTS, json };
};

const mappingOf = (source: unknown): Record<string, unknown> => {
  const json = isRecord(source) ? source['json'] : undefined;
  if (!isRecord(json)) throw new Error('expected a decoded json mapping');
  return json;
};

const issue = (path: string, code: ConfigIssueCode): ConfigIssue => ({ path, code });

const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
};

describe('next and max_pages decode (criterion 1)', () => {
  it("decodes the note's example to the camelCase mapping", () => {
    const decoded = decodeSuccess(fileWith());
    expect(mappingOf(decoded.sources[1])).toEqual({
      items: 'data',
      key: 'id',
      url: 'page_url',
      title: 'title',
      text: 'description',
      next: 'next',
      maxPages: 60,
      publishedAtIsUtc: false,
    });
  });

  for (const maxPages of [2, 3, 99, 100]) {
    it(`accepts max_pages ${maxPages}`, () => {
      const decoded = decodeSuccess(fileWith(withJson({ max_pages: maxPages })));
      expect(mappingOf(decoded.sources[1])['maxPages']).toBe(maxPages);
    });
  }

  for (const path of ['links.next', 'paging.cursors.next_url', 'meta-2.next_page']) {
    it(`accepts the nested next path ${path}`, () => {
      const decoded = decodeSuccess(fileWith(withJson({ next: path })));
      expect(mappingOf(decoded.sources[1])['next']).toBe(path);
    });
  }

  it('leaves both absent on a json-api source that names neither', () => {
    const decoded = decodeSuccess(fileWith(withJson({ next: undefined, max_pages: undefined })));
    const mapping = mappingOf(decoded.sources[1]);
    expect(Object.keys(mapping)).not.toContain('next');
    expect(Object.keys(mapping)).not.toContain('maxPages');
  });

  it('accepts next on an https source whose address has a port and a query', () => {
    const url = 'https://listings.larkspindle.example:8443/api/events?page=1&size=50';
    const decoded = decodeSuccess(fileWith({ ...EVENTS, url }));
    expect(decoded.sources[1]?.url).toBe(url);
    expect(mappingOf(decoded.sources[1])['next']).toBe('next');
  });

  it('accepts a candidate paged source as well as an active one', () => {
    const decoded = decodeSuccess(fileWith({ ...EVENTS, status: 'candidate' }));
    expect(mappingOf(decoded.sources[1])['maxPages']).toBe(60);
  });
});

describe('next and max_pages are refused with the fixed path and code (criterion 1)', () => {
  it('next without max_pages: max_pages is missing', () => {
    expectRejected(fileWith(withJson({ max_pages: undefined })), [
      issue('sources[1].json.max_pages', 'missing'),
    ]);
  });

  it('max_pages without next: next is missing', () => {
    expectRejected(fileWith(withJson({ next: undefined })), [
      issue('sources[1].json.next', 'missing'),
    ]);
  });

  it('an empty next', () => {
    expectRejected(fileWith(withJson({ next: '' })), [
      issue('sources[1].json.next', 'invalid_value'),
    ]);
  });

  const badMaxPages: ReadonlyArray<readonly [unknown, ConfigIssueCode]> = [
    [1, 'invalid_value'],
    [101, 'invalid_value'],
    [2.5, 'invalid_value'],
    [0, 'invalid_value'],
    [-3, 'invalid_value'],
    ['60', 'wrong_type'],
    [null, 'wrong_type'],
    [[60], 'wrong_type'],
  ];
  for (const [value, code] of badMaxPages) {
    it(`a max_pages of ${JSON.stringify(value)} is ${code}`, () => {
      expectRejected(fileWith(withJson({ max_pages: value })), [
        issue('sources[1].json.max_pages', code),
      ]);
    });
  }

  const badNext: ReadonlyArray<readonly [string, unknown, ConfigIssueCode]> = [
    ['a number', 5, 'wrong_type'],
    ['null', null, 'wrong_type'],
    ['an object', { path: 'next' }, 'wrong_type'],
    ['an empty middle name', 'links..next', 'invalid_value'],
    ['nine names', 'a.b.c.d.e.f.g.h.i', 'invalid_value'],
    ['a space', 'next page', 'invalid_value'],
    ['__proto__', '__proto__', 'invalid_value'],
    ['constructor in the middle', 'links.constructor.next', 'invalid_value'],
  ];
  for (const [name, value, code] of badNext) {
    it(`a next that is ${name} is ${code}`, () => {
      expectRejected(fileWith(withJson({ next: value })), [issue('sources[1].json.next', code)]);
    });
  }

  it('next on a source whose address is http', () => {
    const url = 'http://listings.larkspindle.example/api/events?page=1';
    expectRejected(fileWith({ ...EVENTS, url }), [issue('sources[1].json.next', 'invalid_value')]);
  });

  it('an http source without next and max_pages still decodes, as in 0008', () => {
    const url = 'http://listings.larkspindle.example/api/events?page=1';
    const plain = { ...withJson({ next: undefined, max_pages: undefined }), url };
    expect(decodeSuccess(fileWith(plain)).sources[1]?.url).toBe(url);
  });

  it('a feed source with a paged json object is still refused at json', () => {
    expectRejected(
      { tick_minutes: 30, time_zone: 'Etc/UTC', sources: [{ ...FEED, json: PAGED_JSON }] },
      [issue('sources[0].json', 'invalid_value')],
    );
  });

  it('camelCase maxPages is an unknown key', () => {
    expectRejected(fileWith(withJson({ max_pages: undefined, maxPages: 60 })), [
      issue('sources[1].json.<unknown>', 'unknown_key'),
      issue('sources[1].json.max_pages', 'missing'),
    ]);
  });
});

describe('the example file gains one paged source (criterion 1)', () => {
  const example: unknown = JSON.parse(
    readFileSync(new URL('../../config/sources.example.json', import.meta.url), 'utf8'),
  );

  it('decodes, and exactly one source, src-004, names next and max_pages', () => {
    const decoded = decodeSuccess(example);
    const paged = decoded.sources.filter((source: Source) => {
      const json = isRecord(source) ? source['json'] : undefined;
      return isRecord(json) && json['next'] !== undefined;
    });
    expect(paged.map((source: Source) => source.id)).toEqual(['src-004']);
    const [source] = paged;
    if (source === undefined) throw new Error('expected a paged source');
    expect(source.adapter).toBe('json-api');
    expect(source.url).toBe('https://listings.harborvale.example/api/events?per_page=100');
    expect(mappingOf(source)).toEqual({
      items: 'data',
      key: 'id',
      url: 'page_url',
      title: 'title',
      text: 'description',
      next: 'next',
      maxPages: 60,
      publishedAtIsUtc: false,
    });
  });
});
