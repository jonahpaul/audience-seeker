// Criterion 1 of docs/decisions/0008: the json object of a json-api source (extends 0001).
// A json-api source must carry one and a feed source must not; each path is dot-joined names of
// 1 to 64 letters, digits, _ or -, at most 8, never __proto__, constructor or prototype.
// Every host is under .example; every name is invented.
import { describe, expect, it } from '@effect/vitest';

import type { ConfigIssue, ConfigIssueCode } from '../../src/domain/config.js';
import {
  decodeFailure,
  decodeSuccess,
  expectNoEcho,
  expectWellFormedConfigError,
  isRecord,
} from '../support/config-checks.js';

type Raw = Readonly<Record<string, unknown>>;

/** The note's example source. */
const OFFICE: Raw = {
  id: 'src-002',
  status: 'active',
  adapter: 'json-api',
  url: 'https://office.harborvale.example/api/posts?per_page=50',
  cadence_minutes: 60,
  authority: 'official_office',
  role_titles_apply: true,
  json: {
    items: '',
    key: 'id',
    url: 'link',
    title: 'title.rendered',
    text: 'content.rendered',
    published_at: 'date_gmt',
    published_at_is_utc: true,
  },
};

const FEED: Raw = {
  id: 'src-001',
  status: 'active',
  adapter: 'feed',
  url: 'https://news.harborvale.example/feed.xml',
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

const MINIMAL_JSON: Raw = { items: '', key: 'id', title: 'title' };

/** A file with the feed source first and the json-api source second (sources[1]). */
const fileWith = (office: Raw = OFFICE, feed: Raw = FEED): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [feed, office],
});

/** A copy of `raw` without `key`. */
const without = (raw: Raw, key: string): Raw =>
  Object.fromEntries(Object.entries(raw).filter(([name]) => name !== key));

/** The example source with its json object replaced by `json` (or removed when undefined). */
const officeWithJson = (json: unknown): Raw =>
  json === undefined ? without(OFFICE, 'json') : { ...without(OFFICE, 'json'), json };

const withPath = (key: string, value: unknown): Raw =>
  officeWithJson({ ...MINIMAL_JSON, [key]: value });

/** The decoded json mapping of a source, read without relying on the Source type. */
const mappingOf = (source: unknown): unknown => (isRecord(source) ? source['json'] : undefined);

const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
};

const issue = (path: string, code: ConfigIssueCode): ConfigIssue => ({ path, code });

describe('the json object decodes (criterion 1)', () => {
  it("decodes the note's example to the camelCase mapping", () => {
    const decoded = decodeSuccess(fileWith());
    expect(mappingOf(decoded.sources[1])).toEqual({
      items: '',
      key: 'id',
      url: 'link',
      title: 'title.rendered',
      text: 'content.rendered',
      publishedAt: 'date_gmt',
      publishedAtIsUtc: true,
    });
    expect(decoded.sources[1]?.url).toBe(OFFICE['url']);
  });

  it('defaults published_at_is_utc to false and leaves absent paths absent', () => {
    const mapping = mappingOf(decodeSuccess(fileWith(officeWithJson(MINIMAL_JSON))).sources[1]);
    expect(mapping).toEqual({ items: '', key: 'id', title: 'title', publishedAtIsUtc: false });
    const keys = isRecord(mapping) ? Object.keys(mapping).sort() : [];
    expect(keys).toEqual(['items', 'key', 'publishedAtIsUtc', 'title']);
  });

  it('gives a feed source no json field', () => {
    expect(decodeSuccess(fileWith()).sources[0]).not.toHaveProperty('json');
  });

  const acceptedPaths: ReadonlyArray<readonly [string, string]> = [
    ['eight names', 'a.b.c.d.e.f.g.h'],
    ['a 64-character name', 'x'.repeat(64)],
    ['digits, _ and -', 'post_body-2.v1'],
    ['a name that only contains proto', 'protocol.prototypes'],
  ];
  for (const [name, path] of acceptedPaths) {
    it(`accepts a path with ${name}`, () => {
      const mapping = mappingOf(decodeSuccess(fileWith(withPath('text', path))).sources[1]);
      expect(isRecord(mapping) ? mapping['text'] : undefined).toBe(path);
    });
  }
});

describe('the json object is refused with the path of the fault (criterion 1)', () => {
  it('a json-api source without json', () => {
    expectRejected(fileWith(officeWithJson(undefined)), [issue('sources[1].json', 'missing')]);
  });

  it('a feed source with json', () => {
    expectRejected(fileWith(OFFICE, { ...FEED, json: MINIMAL_JSON }), [
      issue('sources[0].json', 'invalid_value'),
    ]);
  });

  for (const value of ['id', ['id'], null, 7]) {
    it(`json that is ${JSON.stringify(value)}, not an object`, () => {
      expectRejected(fileWith(officeWithJson(value)), [issue('sources[1].json', 'wrong_type')]);
    });
  }

  it('an unknown key inside json, without repeating its name', () => {
    const planted = 'varrowickmemo';
    const error = decodeFailure(fileWith(withPath(planted, 'title')));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue('sources[1].json.<unknown>', 'unknown_key')]);
    expectNoEcho(error, [planted]);
  });

  it('a camelCase key inside json', () => {
    expectRejected(fileWith(withPath('publishedAt', 'date_gmt')), [
      issue('sources[1].json.<unknown>', 'unknown_key'),
    ]);
  });

  it('an own __proto__ key inside json, which changes no prototype', () => {
    const json: unknown = JSON.parse('{"items": "", "key": "id", "title": "t", "__proto__": {}}');
    expectRejected(fileWith(officeWithJson(json)), [
      issue('sources[1].json.<unknown>', 'unknown_key'),
    ]);
    expect(Object.getPrototypeOf(json)).toBe(Object.prototype);
  });

  for (const key of ['items', 'key', 'title']) {
    it(`a json object without ${key}`, () => {
      expectRejected(fileWith(officeWithJson(without(MINIMAL_JSON, key))), [
        issue(`sources[1].json.${key}`, 'missing'),
      ]);
    });
  }

  const wrongTypes: ReadonlyArray<readonly [string, unknown]> = [
    ['items', null],
    ['key', 5],
    ['url', ['link']],
    ['title', { rendered: true }],
    ['published_at_is_utc', 'true'],
  ];
  for (const [key, value] of wrongTypes) {
    it(`${key} of the wrong type`, () => {
      expectRejected(fileWith(withPath(key, value)), [
        issue(`sources[1].json.${key}`, 'wrong_type'),
      ]);
    });
  }

  const badPaths: ReadonlyArray<readonly [string, string, string]> = [
    ['an empty middle name', 'title', 'title..rendered'],
    ['an empty first name', 'text', '.rendered'],
    ['an empty last name', 'url', 'link.'],
    ['an empty key path', 'key', ''],
    ['nine names', 'text', 'a.b.c.d.e.f.g.h.i'],
    ['a 65-character name', 'title', 'x'.repeat(65)],
    ['a space', 'title', 'title rendered'],
    ['brackets', 'items', 'data[0]'],
    ['a letter outside ASCII', 'title', 't\u{ED}tulo'],
    ['__proto__', 'key', '__proto__'],
    ['constructor', 'url', 'constructor.name'],
    ['prototype', 'items', 'data.prototype'],
    ['__proto__ in the middle', 'published_at', 'meta.__proto__.date'],
  ];
  for (const [name, key, path] of badPaths) {
    it(`a path with ${name} (${key})`, () => {
      expectRejected(fileWith(withPath(key, path)), [
        issue(`sources[1].json.${key}`, 'invalid_value'),
      ]);
    });
  }

  it('reports every bad path in one json object', () => {
    const json = { ...MINIMAL_JSON, key: 'constructor', title: 'a..b', extra_field: 1 };
    expectRejected(fileWith(officeWithJson(json)), [
      issue('sources[1].json.<unknown>', 'unknown_key'),
      issue('sources[1].json.key', 'invalid_value'),
      issue('sources[1].json.title', 'invalid_value'),
    ]);
  });
});
