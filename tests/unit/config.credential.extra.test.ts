// Points of docs/decisions/0015 that tests/unit/config.credential.test.ts does not pin: the
// template refusals of "Settled" (`{key}` in the host, user information, a fragment), and one
// credential key alone on a source that is not json-api, which reports that key only (no
// `missing` for the other, no issue anywhere else). Every host is under .example; every name is
// invented.
import { describe, expect, it } from '@effect/vitest';

import type { ConfigIssue } from '../../src/domain/config.js';
import {
  decodeFailure,
  decodeSuccess,
  echoedFragments,
  expectWellFormedConfigError,
  isRecord,
} from '../support/config-checks.js';

type Raw = Readonly<Record<string, unknown>>;

const FEED: Raw = {
  id: 'src-news',
  status: 'active',
  adapter: 'feed',
  url: 'https://news.larkfield.example/feed.xml',
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

const PAGE: Raw = {
  id: 'src-club',
  status: 'active',
  adapter: 'page',
  url: 'https://club.larkfield.example/events/',
  cadence_minutes: 120,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  page: { container: 'main', item: 'article' },
};

const RENDERED: Raw = {
  id: 'src-permits',
  status: 'active',
  adapter: 'rendered-page',
  url: 'https://permits.larkfield.example/list',
  cadence_minutes: 360,
  authority: 'permit',
  role_titles_apply: true,
  page: { container: 'table', item: 'tr' },
  render: { wait_for: 'table tr' },
};

const CLIPS_JSON: Raw = {
  items: 'items',
  key: 'clip_id',
  title: 'heading',
  url_template: 'https://video.example/watch?v={key}',
};

const CLIPS: Raw = {
  id: 'src-clips',
  status: 'active',
  adapter: 'json-api',
  url: 'https://search.video.example/v1/clips?q=quill',
  cadence_minutes: 60,
  authority: 'secondary',
  role_titles_apply: false,
  credential_env: 'SOURCE_KEY_2',
  credential_param: 'key',
  json: CLIPS_JSON,
};

/** A file whose first source is a plain feed with another id, and `second` as sources[1]. */
const fileWith = (second: Raw): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [{ ...FEED, id: 'src-first' }, second],
});

const expectRejected = (input: Raw, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
  expect(echoedFragments(input, error)).toEqual([]);
};

const templated = (template: string): Raw =>
  fileWith({ ...CLIPS, json: { ...CLIPS_JSON, url_template: template } });

describe('url_template refusals settled in 0015 (invalid_value at json.url_template)', () => {
  const path = 'sources[1].json.url_template';
  const refused: ReadonlyArray<readonly [string, string]> = [
    ['{key} as the host', 'https://{key}/watch'],
    ['{key} as a subdomain', 'https://{key}.video.example/watch'],
    ['{key} at the end of the host', 'https://video.example{key}/watch'],
    ['{key} as the whole authority after the slashes', 'https://{key}'],
    ['{key} in the port', 'https://video.example:{key}/watch'],
    ['a user name', 'https://viewer@video.example/watch?v={key}'],
    ['a user name and password', 'https://viewer:pass@video.example/watch?v={key}'],
    ['an empty user information', 'https://@video.example/watch?v={key}'],
    ['{key} as the user name', 'https://{key}@video.example/watch'],
    ['a fragment after the key', 'https://video.example/watch?v={key}#top'],
    ['an empty fragment', 'https://video.example/watch?v={key}#'],
    ['{key} in the fragment', 'https://video.example/watch#{key}'],
  ];
  for (const [name, template] of refused) {
    it(`refuses ${name}`, () => {
      expectRejected(templated(template), [{ path, code: 'invalid_value' }]);
    });
  }

  it('accepts {key} right after the host, in the path', () => {
    const template = 'https://video.example/{key}';
    const decoded = decodeSuccess(templated(template));
    const json = decoded.sources[1]?.json;
    expect(isRecord(json) ? json['urlTemplate'] : undefined).toBe(template);
  });
});

describe('url_template with next paging on a source without a key (0010 and 0015)', () => {
  it('decodes both', () => {
    const plain: Raw = {
      ...CLIPS,
      credential_env: undefined,
      credential_param: undefined,
      json: { ...CLIPS_JSON, next: 'page_info.next', max_pages: 5 },
    };
    const raw = JSON.parse(JSON.stringify(plain)) as Raw;
    const json = decodeSuccess(fileWith(raw)).sources[1]?.json;
    expect(json?.urlTemplate).toBe(CLIPS_JSON['url_template']);
    expect(json?.next).toBe('page_info.next');
    expect(json?.maxPages).toBe(5);
  });
});

describe('one credential key alone on a source that is not json-api (0015, "Settled")', () => {
  const others: ReadonlyArray<readonly [string, Raw]> = [
    ['a feed source', FEED],
    ['a page source', PAGE],
    ['a rendered-page source', RENDERED],
  ];
  for (const [name, source] of others) {
    it(`${name} with credential_env alone: only invalid_value at credential_env`, () => {
      expectRejected(fileWith({ ...source, credential_env: 'SOURCE_KEY_1' }), [
        { path: 'sources[1].credential_env', code: 'invalid_value' },
      ]);
    });

    it(`${name} with credential_param alone: only invalid_value at credential_param`, () => {
      expectRejected(fileWith({ ...source, credential_param: 'apikey' }), [
        { path: 'sources[1].credential_param', code: 'invalid_value' },
      ]);
    });

    it(`${name} with a malformed credential_env alone: still only invalid_value`, () => {
      expectRejected(fileWith({ ...source, credential_env: 'not a name' }), [
        { path: 'sources[1].credential_env', code: 'invalid_value' },
      ]);
    });
  }

  it('a feed source over http with both keys: the keys only, not its address', () => {
    const url = 'http://news.larkfield.example/feed.xml';
    expectRejected(
      fileWith({ ...FEED, url, credential_env: 'SOURCE_KEY_1', credential_param: 'apikey' }),
      [
        { path: 'sources[1].credential_env', code: 'invalid_value' },
        { path: 'sources[1].credential_param', code: 'invalid_value' },
      ],
    );
  });
});

describe('url_template naming a credential-like parameter (0015, added after the review)', () => {
  const path = 'sources[1].json.url_template';
  const refused: ReadonlyArray<readonly [string, string]> = [
    ['the key in a credential-like parameter', 'https://video.example/watch?apikey={key}'],
    ['the parameter named key', 'https://video.example/watch?key={key}'],
    ['a credential-like parameter after the key', 'https://video.example/watch?v={key}&token=x'],
    [
      'a credential-like parameter before the key',
      'https://video.example/watch?access_token=x&v={key}',
    ],
    ['a percent-encoded name', 'https://video.example/watch?api%5Fkey=x&v={key}'],
    ['a camel-case name', 'https://video.example/watch?v={key}&clientSecret'],
    ['the key in the path and a credential in the query', 'https://video.example/{key}?sig=1'],
  ];
  for (const [name, template] of refused) {
    it(`refuses ${name} with url_has_credentials`, () => {
      expectRejected(templated(template), [{ path, code: 'url_has_credentials' }]);
    });
  }

  const accepted: ReadonlyArray<readonly [string, string]> = [
    ['{key} as the value of v', 'https://video.example/watch?v={key}'],
    ['{key} as the value of id', 'https://video.example/watch?id={key}'],
    ['a plain parameter beside it', 'https://video.example:8443/watch?list=7&v={key}'],
    ['a word that only starts like one', 'https://video.example/watch?keyword=x&v={key}'],
    ['no query at all', 'https://video.example/c/{key}/about'],
  ];
  for (const [name, template] of accepted) {
    it(`accepts ${name}`, () => {
      const json = decodeSuccess(templated(template)).sources[1]?.json;
      expect(json?.urlTemplate).toBe(template);
    });
  }
});
