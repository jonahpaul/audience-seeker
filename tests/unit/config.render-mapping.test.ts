// Criterion 1 of docs/decisions/0013 and the "Configuration" detail of part A: the render object
// of a rendered-page source (extends 0001 and 0011). A rendered-page source needs both `page`
// (the selectors of 0011) and `render`, and an https address. `render` is
// `{ "wait_for": selector }` with the selector under the limits of 0011 (1 to 200 code points, no
// control character). `render` on any other adapter is refused, and so are unknown keys inside it.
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
const PERMITS: Raw = {
  id: 'src-006',
  status: 'active',
  adapter: 'rendered-page',
  url: 'https://permits.harborvale.example/list',
  cadence_minutes: 360,
  authority: 'permit',
  role_titles_apply: true,
  page: { container: 'table.list', item: 'tr.entry', title: 'td.title', link: 'a' },
  render: { wait_for: 'table.list tr.entry' },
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

const CLUB: Raw = {
  id: 'src-005',
  status: 'active',
  adapter: 'page',
  url: 'https://club.harborvale.example/events/',
  cadence_minutes: 120,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  page: { container: 'main .event-list', item: 'article.event', title: 'h3', link: 'a.more' },
};

const RENDER: Raw = { wait_for: 'table.list tr.entry' };

/** A file with another source first (sources[0]) and the rendered source second (sources[1]). */
const fileWith = (permits: Raw = PERMITS, other: Raw = FEED): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [other, permits],
});

/** A copy of `raw` without `key`. */
const without = (raw: Raw, key: string): Raw =>
  Object.fromEntries(Object.entries(raw).filter(([name]) => name !== key));

/** The example source with its render object replaced by `render` (removed when undefined). */
const permitsWithRender = (render: unknown): Raw =>
  render === undefined ? without(PERMITS, 'render') : { ...without(PERMITS, 'render'), render };

const withWaitFor = (value: unknown): Raw => permitsWithRender({ wait_for: value });

/** The decoded render mapping of a source, read without relying on the Source type. */
const renderOf = (source: unknown): unknown => (isRecord(source) ? source['render'] : undefined);

const waitForOf = (source: unknown): unknown => {
  const render = renderOf(source);
  return isRecord(render) ? render['waitFor'] : undefined;
};

const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
};

const issue = (path: string, code: ConfigIssueCode): ConfigIssue => ({ path, code });

/** Escapes control characters so test names stay on one line. */
const show = (value: string): string =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

describe('a rendered-page source decodes (criterion 1)', () => {
  it("decodes the note's example with its page and render mappings", () => {
    const decoded = decodeSuccess(fileWith());
    const permits = decoded.sources[1];
    expect(permits?.adapter).toBe('rendered-page');
    expect(permits?.url).toBe(PERMITS['url']);
    expect(permits?.cadenceMinutes).toBe(360);
    expect(permits?.authority).toBe('permit');
    expect(permits?.roleTitlesApply).toBe(true);
    expect(isRecord(permits) ? permits['page'] : undefined).toEqual({
      container: 'table.list',
      item: 'tr.entry',
      title: 'td.title',
      link: 'a',
    });
    // RenderMapping is { waitFor }: the configuration's snake_case key is not kept.
    const render = renderOf(permits);
    expect(render).toEqual({ waitFor: 'table.list tr.entry' });
    expect(isRecord(render) ? Object.keys(render) : []).toEqual(['waitFor']);
  });

  it('gives a rendered source no json field, and the other adapters no render field', () => {
    const decoded = decodeSuccess({
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [FEED, OFFICE, CLUB, PERMITS],
    });
    expect(decoded.sources[0]).not.toHaveProperty('render');
    expect(decoded.sources[1]).not.toHaveProperty('render');
    expect(decoded.sources[2]).not.toHaveProperty('render');
    expect(decoded.sources[3]).not.toHaveProperty('json');
    expect(decoded.sources[3]).toHaveProperty('render');
    expect(decoded.sources[3]).toHaveProperty('page');
  });

  it('decodes a rendered source with only the required page selectors', () => {
    const minimal = { ...PERMITS, page: { container: 'table.list', item: 'tr.entry' } };
    const decoded = decodeSuccess(fileWith(minimal));
    expect(isRecord(decoded.sources[1]) ? decoded.sources[1]['page'] : undefined).toEqual({
      container: 'table.list',
      item: 'tr.entry',
    });
    expect(waitForOf(decoded.sources[1])).toBe('table.list tr.entry');
  });

  it('decodes each status and the permit authority on a rendered source', () => {
    for (const status of ['candidate', 'active', 'retired']) {
      const decoded = decodeSuccess(fileWith({ ...PERMITS, status }));
      expect(decoded.sources[1]?.status, status).toBe(status);
    }
  });

  const accepted: ReadonlyArray<readonly [string, string]> = [
    ['one character', 'a'],
    ['200 characters', 'x'.repeat(200)],
    ['200 code points outside the BMP', '\u{1F30A}'.repeat(200)],
    ['a descendant combinator', 'table.list tr.entry'],
    ['a child combinator', 'table.list > tbody > tr.entry'],
    ['an attribute with quotes', 'tr[data-state="ready"]'],
    ['a pseudo-class', 'tr.entry:nth-child(2n+1)'],
    ['a letter outside ASCII', 'td.t\u{ED}tulo'],
    ['a selector list', 'tr.entry, li.entry'],
    // Decoding checks length and characters only, as for the selectors of 0011.
    ['an unterminated attribute', 'tr['],
  ];
  for (const [name, selector] of accepted) {
    it(`accepts wait_for with ${name}, kept as written`, () => {
      const decoded = decodeSuccess(fileWith(withWaitFor(selector)));
      expect(waitForOf(decoded.sources[1])).toBe(selector);
    });
  }

  it('accepts a rendered source with an https address that has a port, path and query', () => {
    const url = 'https://permits.harborvale.example:8443/list?ward=3&sort=date';
    const decoded = decodeSuccess(fileWith({ ...PERMITS, url }));
    expect(decoded.sources[1]?.url).toBe(url);
  });

  it('still accepts an http address on a feed and on a page source', () => {
    const feed = { ...FEED, url: 'http://news.harborvale.example/feed.xml' };
    const club = { ...CLUB, url: 'http://club.harborvale.example/events/' };
    const decoded = decodeSuccess({
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [feed, club, PERMITS],
    });
    expect(decoded.sources[0]?.url).toBe(feed['url']);
    expect(decoded.sources[1]?.url).toBe(club['url']);
  });
});

describe('a rendered-page source is refused with the fixed path and code (criterion 1)', () => {
  it('without render', () => {
    expectRejected(fileWith(permitsWithRender(undefined)), [issue('sources[1].render', 'missing')]);
  });

  it('without page', () => {
    expectRejected(fileWith(without(PERMITS, 'page')), [issue('sources[1].page', 'missing')]);
  });

  it('without page and without render, reporting both, sorted by path', () => {
    const bare = without(without(PERMITS, 'page'), 'render');
    expectRejected(fileWith(bare), [
      issue('sources[1].page', 'missing'),
      issue('sources[1].render', 'missing'),
    ]);
  });

  it('with json', () => {
    // Only a json-api source carries json (docs/decisions/0008).
    expectRejected(fileWith({ ...PERMITS, json: { items: '', key: 'id', title: 'title' } }), [
      issue('sources[1].json', 'invalid_value'),
    ]);
  });

  it('with a fault in its page object, at the page path of 0011', () => {
    const page = { container: '', item: 'tr.entry', extra_field: 'x' };
    expectRejected(fileWith({ ...PERMITS, page }), [
      issue('sources[1].page.<unknown>', 'unknown_key'),
      issue('sources[1].page.container', 'invalid_value'),
    ]);
  });

  // The note requires an https address but names no code for an http one; the path is fixed,
  // the code is one of the two the existing address rules use.
  const insecure: ReadonlyArray<readonly [string, string]> = [
    ['an http address', 'http://permits.harborvale.example/list'],
    ['an http address with a port', 'http://permits.harborvale.example:8080/list'],
  ];
  for (const [name, url] of insecure) {
    it(`with ${name}: one issue at its url`, () => {
      const error = decodeFailure(fileWith({ ...PERMITS, url }));
      expectWellFormedConfigError(error);
      expect(error.issues).toHaveLength(1);
      expect(error.issues[0]?.path).toBe('sources[1].url');
      expect(['invalid_value', 'not_http_url']).toContain(error.issues[0]?.code);
    });
  }

  const notHttp: ReadonlyArray<readonly [string, string]> = [
    ['an ftp address', 'ftp://permits.harborvale.example/list'],
    ['a relative address', '/list'],
    ['an address without a scheme', 'permits.harborvale.example/list'],
  ];
  for (const [name, url] of notHttp) {
    it(`with ${name}: not_http_url at its url, as for any source`, () => {
      expectRejected(fileWith({ ...PERMITS, url }), [issue('sources[1].url', 'not_http_url')]);
    });
  }

  for (const value of ['table.list tr.entry', ['tr.entry'], null, 7, true]) {
    it(`with render that is ${JSON.stringify(value)}, not an object`, () => {
      expectRejected(fileWith(permitsWithRender(value)), [
        issue('sources[1].render', 'wrong_type'),
      ]);
    });
  }

  it('with an empty render object', () => {
    expectRejected(fileWith(permitsWithRender({})), [
      issue('sources[1].render.wait_for', 'missing'),
    ]);
  });

  it('with waitFor written in camelCase, which is not a render key', () => {
    expectRejected(fileWith(permitsWithRender({ waitFor: 'tr.entry' })), [
      issue('sources[1].render.<unknown>', 'unknown_key'),
      issue('sources[1].render.wait_for', 'missing'),
    ]);
  });

  it('wait_for empty is invalid_value', () => {
    expectRejected(fileWith(withWaitFor('')), [
      issue('sources[1].render.wait_for', 'invalid_value'),
    ]);
  });

  it('wait_for of 201 characters is invalid_value', () => {
    expectRejected(fileWith(withWaitFor('x'.repeat(201))), [
      issue('sources[1].render.wait_for', 'invalid_value'),
    ]);
  });

  it('wait_for of 201 code points outside the BMP is invalid_value', () => {
    expectRejected(fileWith(withWaitFor('\u{1F30A}'.repeat(201))), [
      issue('sources[1].render.wait_for', 'invalid_value'),
    ]);
  });

  for (const value of [5, null, ['tr.entry'], { css: 'tr.entry' }, false]) {
    it(`wait_for ${JSON.stringify(value)} is wrong_type`, () => {
      expectRejected(fileWith(withWaitFor(value)), [
        issue('sources[1].render.wait_for', 'wrong_type'),
      ]);
    });
  }

  const controls: ReadonlyArray<string> = [
    'tr\n.entry',
    'tr\t.entry',
    'tr.entry\r',
    '\u0000tr',
    'tr\u001b[0m',
    'tr\u001f',
    'tr\u007f',
    'tr\u0085',
    'tr\u009f',
  ];
  for (const value of controls) {
    it(`wait_for ${show(value)}, holding a control character, is invalid_value`, () => {
      expectRejected(fileWith(withWaitFor(value)), [
        issue('sources[1].render.wait_for', 'invalid_value'),
      ]);
    });
  }

  it('does not repeat a refused wait_for in the error', () => {
    const planted = 'tr.PLANTEDwaitforword';
    const error = decodeFailure(fileWith(withWaitFor(`${planted}\n`)));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue('sources[1].render.wait_for', 'invalid_value')]);
    expectNoEcho(error, [planted]);
  });

  it('an unknown key inside render, without repeating its name or value', () => {
    const plantedKey = 'PLANTEDrenderkey';
    const plantedValue = 'PLANTEDrendervalue';
    const render = { ...RENDER, [plantedKey]: plantedValue };
    const error = decodeFailure(fileWith(permitsWithRender(render)));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue('sources[1].render.<unknown>', 'unknown_key')]);
    expectNoEcho(error, [plantedKey, plantedValue]);
  });

  for (const key of ['timeout_ms', 'wait_ms', 'scripts', 'cookies', 'container']) {
    it(`the key ${key}, which is not a render key`, () => {
      expectRejected(fileWith(permitsWithRender({ ...RENDER, [key]: 1 })), [
        issue('sources[1].render.<unknown>', 'unknown_key'),
      ]);
    });
  }

  it('an own __proto__ key inside render, which changes no prototype', () => {
    const render: unknown = JSON.parse('{"wait_for": "tr.entry", "__proto__": {}}');
    expectRejected(fileWith(permitsWithRender(render)), [
      issue('sources[1].render.<unknown>', 'unknown_key'),
    ]);
    expect(Object.getPrototypeOf(render)).toBe(Object.prototype);
  });

  it('reports every fault in one render object, sorted by path', () => {
    expectRejected(fileWith(permitsWithRender({ wait_for: 9, extra_field: 1 })), [
      issue('sources[1].render.<unknown>', 'unknown_key'),
      issue('sources[1].render.wait_for', 'wrong_type'),
    ]);
  });

  it('reports a fault at sources[0] when the rendered source comes first', () => {
    const permits = { ...PERMITS, render: { wait_for: '' } };
    expectRejected({ tick_minutes: 30, time_zone: 'Etc/UTC', sources: [permits, FEED] }, [
      issue('sources[0].render.wait_for', 'invalid_value'),
    ]);
  });
});

describe('render on any other adapter is refused (criterion 1)', () => {
  const others: ReadonlyArray<readonly [string, Raw]> = [
    ['a feed source', FEED],
    ['a json-api source', OFFICE],
    ['a page source', CLUB],
  ];
  for (const [name, source] of others) {
    it(`${name} with render is invalid_value at its render`, () => {
      expectRejected(fileWith(PERMITS, { ...source, render: RENDER }), [
        issue('sources[0].render', 'invalid_value'),
      ]);
    });
  }

  it('a feed source with page and render is refused for both', () => {
    const feed = { ...FEED, page: { container: 'ul', item: 'li' }, render: RENDER };
    expectRejected(fileWith(PERMITS, feed), [
      issue('sources[0].page', 'invalid_value'),
      issue('sources[0].render', 'invalid_value'),
    ]);
  });
});

describe('the adapter value rendered-page (criterion 1)', () => {
  for (const adapter of ['Rendered-Page', 'rendered_page', 'rendered', 'renderedpage', 'browser']) {
    it(`${adapter} is not an adapter`, () => {
      // Whether page and render are also reported next to an unknown adapter is not settled.
      const error = decodeFailure(fileWith({ ...PERMITS, adapter }));
      expectWellFormedConfigError(error);
      expect(error.issues).toContainEqual(issue('sources[1].adapter', 'invalid_value'));
    });
  }
});
