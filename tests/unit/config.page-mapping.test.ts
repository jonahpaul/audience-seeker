// Criterion 1 of docs/decisions/0011: the page object of a page source (extends 0001).
// A page source must carry one and no other source may; container and item are required, title
// and link optional, each a CSS selector of 1 to 200 characters with no control characters.
// Decoding does not parse the selector: that is found when the page is read.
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
const CLUB: Raw = {
  id: 'src-005',
  status: 'active',
  adapter: 'page',
  url: 'https://club.harborvale.example/events/',
  cadence_minutes: 120,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  page: {
    container: 'main .event-list',
    item: 'article.event',
    title: 'h3',
    link: 'a.more',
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

const OFFICE: Raw = {
  id: 'src-002',
  status: 'active',
  adapter: 'json-api',
  url: 'https://office.harborvale.example/api/posts',
  cadence_minutes: 60,
  authority: 'official_office',
  role_titles_apply: true,
  json: { items: '', key: 'id', title: 'title' },
};

const MINIMAL_PAGE: Raw = { container: 'ul.events', item: 'li' };

/** A file with the feed source first and the page source second (sources[1]). */
const fileWith = (club: Raw = CLUB, feed: Raw = FEED): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [feed, club],
});

/** A copy of `raw` without `key`. */
const without = (raw: Raw, key: string): Raw =>
  Object.fromEntries(Object.entries(raw).filter(([name]) => name !== key));

/** The example source with its page object replaced by `page` (or removed when undefined). */
const clubWithPage = (page: unknown): Raw =>
  page === undefined ? without(CLUB, 'page') : { ...without(CLUB, 'page'), page };

const withSelector = (key: string, value: unknown): Raw =>
  clubWithPage({ ...MINIMAL_PAGE, [key]: value });

/** The decoded page mapping of a source, read without relying on the Source type. */
const mappingOf = (source: unknown): unknown => (isRecord(source) ? source['page'] : undefined);

const selectorOf = (source: unknown, key: string): unknown => {
  const mapping = mappingOf(source);
  return isRecord(mapping) ? mapping[key] : undefined;
};

const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
};

const issue = (path: string, code: ConfigIssueCode): ConfigIssue => ({ path, code });

const SELECTOR_KEYS: ReadonlyArray<string> = ['container', 'item', 'title', 'link'];

/** Escapes control characters so test names stay on one line. */
const show = (value: string): string =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

describe('the page object decodes (criterion 1)', () => {
  it("decodes the note's example to its mapping", () => {
    const decoded = decodeSuccess(fileWith());
    const club = decoded.sources[1];
    expect(mappingOf(club)).toEqual({
      container: 'main .event-list',
      item: 'article.event',
      title: 'h3',
      link: 'a.more',
    });
    expect(club?.adapter).toBe('page');
    expect(club?.url).toBe(CLUB['url']);
    expect(club?.cadenceMinutes).toBe(120);
    expect(club?.authority).toBe('organizer_first_party');
  });

  it('leaves title and link absent when they are not given', () => {
    const mapping = mappingOf(decodeSuccess(fileWith(clubWithPage(MINIMAL_PAGE))).sources[1]);
    expect(mapping).toEqual({ container: 'ul.events', item: 'li' });
    const keys = isRecord(mapping) ? Object.keys(mapping).sort() : [];
    expect(keys).toEqual(['container', 'item']);
  });

  it('gives a page source no json field, and feed and json-api sources no page field', () => {
    const decoded = decodeSuccess({
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [FEED, OFFICE, CLUB],
    });
    expect(decoded.sources[0]).not.toHaveProperty('page');
    expect(decoded.sources[1]).not.toHaveProperty('page');
    expect(decoded.sources[2]).not.toHaveProperty('json');
    expect(decoded.sources[2]).toHaveProperty('page');
  });

  const acceptedSelectors: ReadonlyArray<readonly [string, string]> = [
    ['one character', 'a'],
    ['200 characters', 'x'.repeat(200)],
    ['a child combinator', 'main > .event-list'],
    ['an attribute with quotes', 'a[href^="/events/"]'],
    ['a pseudo-class', 'li:nth-child(2n+1)'],
    ['a letter outside ASCII', 'h3.t\u{ED}tulo'],
    ['a selector list', 'h2, h3'],
    // Decoding checks length and characters only; parsing is found when the page is read.
    ['an unterminated attribute', 'div['],
    ['an empty pseudo-element', 'a::'],
  ];
  for (const key of SELECTOR_KEYS) {
    for (const [name, selector] of acceptedSelectors) {
      it(`accepts ${key} with ${name}, kept as written`, () => {
        const decoded = decodeSuccess(fileWith(withSelector(key, selector)));
        expect(selectorOf(decoded.sources[1], key)).toBe(selector);
      });
    }
  }
});

describe('the page object is refused with the fixed path and code (criterion 1)', () => {
  it('a page source without page', () => {
    expectRejected(fileWith(clubWithPage(undefined)), [issue('sources[1].page', 'missing')]);
  });

  it('a feed source with page', () => {
    expectRejected(fileWith(CLUB, { ...FEED, page: MINIMAL_PAGE }), [
      issue('sources[0].page', 'invalid_value'),
    ]);
  });

  it('a json-api source with page', () => {
    expectRejected(fileWith(CLUB, { ...OFFICE, page: MINIMAL_PAGE }), [
      issue('sources[0].page', 'invalid_value'),
    ]);
  });

  it('a page source with json', () => {
    // Only a json-api source carries json (docs/decisions/0008).
    expectRejected(fileWith({ ...CLUB, json: { items: '', key: 'id', title: 'title' } }), [
      issue('sources[1].json', 'invalid_value'),
    ]);
  });

  for (const value of ['main .event-list', ['article.event'], null, 7, true]) {
    it(`page that is ${JSON.stringify(value)}, not an object`, () => {
      expectRejected(fileWith(clubWithPage(value)), [issue('sources[1].page', 'wrong_type')]);
    });
  }

  for (const key of ['container', 'item']) {
    it(`a page object without ${key}`, () => {
      expectRejected(fileWith(clubWithPage(without(MINIMAL_PAGE, key))), [
        issue(`sources[1].page.${key}`, 'missing'),
      ]);
    });
  }

  it('an empty page object, reporting both required selectors', () => {
    expectRejected(fileWith(clubWithPage({})), [
      issue('sources[1].page.container', 'missing'),
      issue('sources[1].page.item', 'missing'),
    ]);
  });

  for (const key of SELECTOR_KEYS) {
    describe(key, () => {
      it('empty is invalid_value', () => {
        expectRejected(fileWith(withSelector(key, '')), [
          issue(`sources[1].page.${key}`, 'invalid_value'),
        ]);
      });

      it('201 characters is invalid_value', () => {
        expectRejected(fileWith(withSelector(key, 'x'.repeat(201))), [
          issue(`sources[1].page.${key}`, 'invalid_value'),
        ]);
      });

      for (const value of [5, null, ['h3'], { css: 'h3' }, false]) {
        it(`${JSON.stringify(value)} is wrong_type`, () => {
          expectRejected(fileWith(withSelector(key, value)), [
            issue(`sources[1].page.${key}`, 'wrong_type'),
          ]);
        });
      }

      const controls: ReadonlyArray<string> = [
        'article\n.event',
        'article\t.event',
        'h3\r',
        '\u0000h3',
        'a\u001b[0m',
        'h3\u007f',
        'h3\u0085',
      ];
      for (const value of controls) {
        it(`${show(value)}, holding a control character, is invalid_value`, () => {
          expectRejected(fileWith(withSelector(key, value)), [
            issue(`sources[1].page.${key}`, 'invalid_value'),
          ]);
        });
      }
    });
  }

  it('does not repeat a refused selector in the error', () => {
    const planted = 'article.PLANTEDselectorword';
    const error = decodeFailure(fileWith(withSelector('item', `${planted}\n`)));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue('sources[1].page.item', 'invalid_value')]);
    expectNoEcho(error, [planted]);
  });

  it('an unknown key inside page, without repeating its name or value', () => {
    const plantedKey = 'PLANTEDextrakey';
    const plantedValue = 'PLANTEDextravalue';
    const error = decodeFailure(fileWith(withSelector(plantedKey, plantedValue)));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue('sources[1].page.<unknown>', 'unknown_key')]);
    expectNoEcho(error, [plantedKey, plantedValue]);
  });

  for (const key of ['Title', 'href', 'text', 'items']) {
    it(`the key ${key}, which is not a page key`, () => {
      expectRejected(fileWith(withSelector(key, 'h3')), [
        issue('sources[1].page.<unknown>', 'unknown_key'),
      ]);
    });
  }

  it('an own __proto__ key inside page, which changes no prototype', () => {
    const page: unknown = JSON.parse('{"container": "ul", "item": "li", "__proto__": {}}');
    expectRejected(fileWith(clubWithPage(page)), [
      issue('sources[1].page.<unknown>', 'unknown_key'),
    ]);
    expect(Object.getPrototypeOf(page)).toBe(Object.prototype);
  });

  it('reports every fault in one page object, sorted by path', () => {
    const page = { container: '', item: 5, link: 'a\n', extra_field: 1 };
    expectRejected(fileWith(clubWithPage(page)), [
      issue('sources[1].page.<unknown>', 'unknown_key'),
      issue('sources[1].page.container', 'invalid_value'),
      issue('sources[1].page.item', 'wrong_type'),
      issue('sources[1].page.link', 'invalid_value'),
    ]);
  });

  it('reports a fault at sources[0] when the page source comes first', () => {
    const club = { ...CLUB, page: { ...MINIMAL_PAGE, item: '' } };
    expectRejected({ tick_minutes: 30, time_zone: 'Etc/UTC', sources: [club, FEED] }, [
      issue('sources[0].page.item', 'invalid_value'),
    ]);
  });
});
