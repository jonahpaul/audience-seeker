// Criterion 1 of docs/decisions/0015 (JSON sources that need a key): rule 2 in full and rule 6's
// `url_template` (extends 0001, 0008 and 0010; C22, C23).
//
// Rule 2: `credential_env` and `credential_param` are allowed only on a json-api source, and only
// together. `credential_param` is 1 to 32 characters, a letter and then letters, digits, `_` or
// `-`. The source's `url` must be https and must not already carry a parameter of that name
// (compared after percent-decoding, without regard to letter case). A keyed source has no `next` paging. Each breach is
// a configuration issue that repeats no value.
//
// Rule 6: `url_template` in the json object is an https address containing `{key}` exactly once;
// it excludes the json object's `url`.
//
// Every host is under .example; every name is invented. Values that could look like credentials
// are assembled at run time.
import { describe, expect, it } from '@effect/vitest';

import type { ConfigIssue, ConfigIssueCode } from '../../src/domain/config.js';
import {
  decodeFailure,
  decodeSuccess,
  echoedFragments,
  expectNoEcho,
  expectWellFormedConfigError,
  inventToken,
  isRecord,
} from '../support/config-checks.js';

type Raw = Readonly<Record<string, unknown>>;

const TICKETS_URL = 'https://tickets.larkfield.example/api/v2/events?keyword=quill&size=20';

const TICKETS_JSON: Raw = {
  items: 'results',
  key: 'id',
  url: 'link',
  title: 'name',
  text: 'info',
};

/** The note's keyed json-api source, as the second source of the file (sources[1]). */
const TICKETS: Raw = {
  id: 'src-tickets',
  status: 'active',
  adapter: 'json-api',
  url: TICKETS_URL,
  cadence_minutes: 60,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  credential_env: 'SOURCE_KEY_1',
  credential_param: 'apikey',
  json: TICKETS_JSON,
};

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
  page: { container: 'main .event-list', item: 'article.event', title: 'h3', link: 'a.more' },
};

const RENDERED: Raw = {
  id: 'src-permits',
  status: 'active',
  adapter: 'rendered-page',
  url: 'https://permits.larkfield.example/list',
  cadence_minutes: 360,
  authority: 'permit',
  role_titles_apply: true,
  page: { container: 'table.list', item: 'tr.entry', title: 'td.title', link: 'a' },
  render: { wait_for: 'table.list tr.entry' },
};

/** The clip search of rule 6: entries carry only an id, and the template builds the address. */
const CLIPS_JSON: Raw = {
  items: 'items',
  key: 'clip_id',
  title: 'heading',
  text: 'summary',
  url_template: 'https://video.example/watch?v={key}',
};

const CLIPS: Raw = {
  id: 'src-clips',
  status: 'active',
  adapter: 'json-api',
  url: 'https://search.video.example/v1/clips?q=quill',
  cadence_minutes: 1440,
  authority: 'secondary',
  role_titles_apply: false,
  credential_env: 'SOURCE_KEY_2',
  credential_param: 'key',
  json: CLIPS_JSON,
};

/** A file with the feed first (sources[0]) and `second` as sources[1]. */
const fileWith = (second: Raw, first: Raw = FEED): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [first, second],
});

const without = (raw: Raw, key: string): Raw =>
  Object.fromEntries(Object.entries(raw).filter(([name]) => name !== key));

/** `raw` with `patch` applied; a value of undefined removes the key. */
const patched = (raw: Raw, patch: Raw): Raw =>
  Object.entries(patch).reduce<Raw>(
    (acc, [key, value]) => (value === undefined ? without(acc, key) : { ...acc, [key]: value }),
    raw,
  );

const ticketsWith = (patch: Raw): Raw => patched(TICKETS, patch);

const clipsJsonWith = (patch: Raw): Raw => ({ ...CLIPS, json: patched(CLIPS_JSON, patch) });

const fieldOf = (source: unknown, name: string): unknown =>
  isRecord(source) ? source[name] : undefined;

const mappingOf = (source: unknown): Record<string, unknown> => {
  const json = fieldOf(source, 'json');
  if (!isRecord(json)) throw new Error('expected a decoded json mapping');
  return json;
};

const issue = (path: string, code: ConfigIssueCode): ConfigIssue => ({ path, code });

const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
  expect(echoedFragments(input, error)).toEqual([]);
};

/** The one issue of a refused file, with its path fixed and its code one of `codes`. */
const expectOneIssueAt = (
  input: unknown,
  path: string,
  codes: ReadonlyArray<ConfigIssueCode>,
): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toHaveLength(1);
  expect(error.issues[0]?.path).toBe(path);
  expect(codes).toContain(error.issues[0]?.code);
  expect(echoedFragments(input, error)).toEqual([]);
};

/** Escapes control characters so test names stay on one line. */
const show = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

// ---------------------------------------------------------------------------------------
// Rule 2: a keyed json-api source decodes.
// ---------------------------------------------------------------------------------------

describe('a keyed json-api source decodes (criterion 1, rule 2)', () => {
  it("decodes the note's example: credentialEnv and credentialParam, the rest as before", () => {
    const decoded = decodeSuccess(fileWith(TICKETS));
    const source = decoded.sources[1];
    expect(source?.adapter).toBe('json-api');
    expect(source?.url).toBe(TICKETS_URL);
    expect(source?.credentialEnv).toBe('SOURCE_KEY_1');
    expect(fieldOf(source, 'credentialParam')).toBe('apikey');
    expect(mappingOf(source)).toEqual({
      items: 'results',
      key: 'id',
      url: 'link',
      title: 'name',
      text: 'info',
      publishedAtIsUtc: false,
    });
  });

  it('keeps the snake_case keys out of the decoded source', () => {
    const source = decodeSuccess(fileWith(TICKETS)).sources[1];
    expect(isRecord(source) ? Object.keys(source) : []).not.toContain('credential_param');
    expect(isRecord(source) ? Object.keys(source) : []).not.toContain('credential_env');
  });

  it('leaves both absent on a json-api source that names neither', () => {
    const plain = ticketsWith({ credential_env: undefined, credential_param: undefined });
    const source = decodeSuccess(fileWith(plain)).sources[1];
    expect(source).not.toHaveProperty('credentialEnv');
    expect(source).not.toHaveProperty('credentialParam');
  });

  it('gives the sources of the other adapters neither field', () => {
    const decoded = decodeSuccess({
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [FEED, PAGE, RENDERED, TICKETS],
    });
    for (const source of decoded.sources.slice(0, 3)) {
      expect(source).not.toHaveProperty('credentialEnv');
      expect(source).not.toHaveProperty('credentialParam');
    }
    expect(fieldOf(decoded.sources[3], 'credentialParam')).toBe('apikey');
  });

  it('keeps only the names, even when the variable is set in the environment', () => {
    const name = 'LARKFIELD_DECODE_ONLY_KEY';
    const planted = inventToken(1511, 40);
    const previous = process.env[name];
    process.env[name] = planted;
    try {
      const decoded = decodeSuccess(fileWith(ticketsWith({ credential_env: name })));
      expect(decoded.sources[1]?.credentialEnv).toBe(name);
      expect(JSON.stringify(decoded).includes(planted)).toBe(false);
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = previous;
    }
  });

  it('accepts a candidate and a retired keyed source as well as an active one', () => {
    for (const status of ['candidate', 'retired']) {
      const decoded = decodeSuccess(fileWith(ticketsWith({ status })));
      expect(fieldOf(decoded.sources[1], 'credentialParam'), status).toBe('apikey');
    }
  });

  const acceptedParams: ReadonlyArray<readonly [string, string]> = [
    ['one letter', 'k'],
    ['a lowercase word', 'apikey'],
    ['an underscore', 'api_key'],
    ['a hyphen and digits', 'X-Key-2'],
    ['a capital and a digit', 'Q9'],
    ['32 characters', `a${'b'.repeat(31)}`],
    ['a letter, then only underscores and hyphens', 'k_-_'],
  ];
  for (const [name, param] of acceptedParams) {
    it(`accepts a credential_param with ${name}, kept as written`, () => {
      const decoded = decodeSuccess(fileWith(ticketsWith({ credential_param: param })));
      expect(fieldOf(decoded.sources[1], 'credentialParam')).toBe(param);
    });
  }

  const acceptedUrls: ReadonlyArray<readonly [string, string]> = [
    ['no query', 'https://tickets.larkfield.example/api/v2/events'],
    ['a port and a query', 'https://tickets.larkfield.example:8443/api/v2/events?size=20'],
    // A longer name or the name as a value is not it (another letter case is: 0015, added after
    // the review).
    [
      'a longer name that starts with it',
      'https://tickets.larkfield.example/api/events?clientele=1',
    ],
    ['the name as a value', 'https://tickets.larkfield.example/api/events?q=client'],
    ['the name inside the path', 'https://tickets.larkfield.example/client/events?size=5'],
  ];
  for (const [name, url] of acceptedUrls) {
    it(`accepts an https url with ${name} beside credential_param client`, () => {
      const decoded = decodeSuccess(fileWith(ticketsWith({ url, credential_param: 'client' })));
      expect(decoded.sources[1]?.url).toBe(url);
      expect(fieldOf(decoded.sources[1], 'credentialParam')).toBe('client');
    });
  }
});

// ---------------------------------------------------------------------------------------
// Rule 2: where the two keys are allowed.
// ---------------------------------------------------------------------------------------

describe('the two keys only on a json-api source (criterion 1, rule 2)', () => {
  const credential: Raw = { credential_env: 'SOURCE_KEY_1', credential_param: 'apikey' };
  const others: ReadonlyArray<readonly [string, Raw]> = [
    ['a feed source', FEED],
    ['a page source', PAGE],
    ['a rendered-page source', RENDERED],
  ];

  for (const [name, source] of others) {
    it(`${name} with both keys: invalid_value at each of them`, () => {
      expectRejected(fileWith({ ...source, ...credential }, TICKETS), [
        issue('sources[1].credential_env', 'invalid_value'),
        issue('sources[1].credential_param', 'invalid_value'),
      ]);
    });

    it(`${name} with credential_env alone: refused at credential_env`, () => {
      const error = decodeFailure(fileWith({ ...source, credential_env: 'SOURCE_KEY_1' }, TICKETS));
      expectWellFormedConfigError(error);
      expect(error.issues).toContainEqual(issue('sources[1].credential_env', 'invalid_value'));
      expect(error.issues.every((i) => i.path.startsWith('sources[1].credential_'))).toBe(true);
    });

    it(`${name} with credential_param alone: refused at credential_param`, () => {
      const error = decodeFailure(fileWith({ ...source, credential_param: 'apikey' }, TICKETS));
      expectWellFormedConfigError(error);
      expect(error.issues).toContainEqual(issue('sources[1].credential_param', 'invalid_value'));
      expect(error.issues.every((i) => i.path.startsWith('sources[1].credential_'))).toBe(true);
    });
  }

  it('a feed source with both keys as the first source reports at sources[0]', () => {
    expectRejected(
      { tick_minutes: 30, time_zone: 'Etc/UTC', sources: [{ ...FEED, ...credential }, TICKETS] },
      [
        issue('sources[0].credential_env', 'invalid_value'),
        issue('sources[0].credential_param', 'invalid_value'),
      ],
    );
  });
});

describe('the two keys only together (criterion 1, rule 2)', () => {
  it('credential_env without credential_param: credential_param is missing', () => {
    expectRejected(fileWith(ticketsWith({ credential_param: undefined })), [
      issue('sources[1].credential_param', 'missing'),
    ]);
  });

  it('credential_param without credential_env: credential_env is missing', () => {
    expectRejected(fileWith(ticketsWith({ credential_env: undefined })), [
      issue('sources[1].credential_env', 'missing'),
    ]);
  });

  it('a bad credential_env beside a good credential_param is only not_env_var_name', () => {
    expectRejected(fileWith(ticketsWith({ credential_env: 'not-a-name' })), [
      issue('sources[1].credential_env', 'not_env_var_name'),
    ]);
  });

  it('camelCase credentialParam is an unknown key, and credential_param is missing', () => {
    const camel = ticketsWith({ credential_param: undefined, credentialParam: 'apikey' });
    expectRejected(fileWith(camel), [
      issue('sources[1].<unknown>', 'unknown_key'),
      issue('sources[1].credential_param', 'missing'),
    ]);
  });
});

// ---------------------------------------------------------------------------------------
// Rule 2: the shape of credential_param.
// ---------------------------------------------------------------------------------------

describe('the shape of credential_param (criterion 1, rule 2)', () => {
  const invalid: ReadonlyArray<readonly [string, string]> = [
    ['empty', ''],
    ['33 characters', `a${'b'.repeat(32)}`],
    ['a digit first', '1key'],
    ['an underscore first', '_key'],
    ['a hyphen first', '-key'],
    ['a space', 'api key'],
    ['a dot', 'api.key'],
    ['an equals sign', 'key='],
    ['an ampersand', 'k&y'],
    ['a percent sign', 'api%5Fkey'],
    ['a plus sign', 'api+key'],
    ['brackets', 'key[]'],
    ['a letter outside ASCII', 'cl\u{E9}'],
    ['a line feed', 'apikey\n'],
    ['a tab', 'api\tkey'],
    ['a DEL', 'apikey\u007f'],
    ['a leading space', ' apikey'],
  ];
  for (const [name, value] of invalid) {
    it(`${name} (${show(value)}) is invalid_value`, () => {
      expectRejected(fileWith(ticketsWith({ credential_param: value })), [
        issue('sources[1].credential_param', 'invalid_value'),
      ]);
    });
  }

  const wrongType: ReadonlyArray<unknown> = [7, null, true, ['apikey'], { name: 'apikey' }];
  for (const value of wrongType) {
    it(`${show(value)} is wrong_type`, () => {
      expectRejected(fileWith(ticketsWith({ credential_param: value })), [
        issue('sources[1].credential_param', 'wrong_type'),
      ]);
    });
  }

  it('does not repeat a refused credential_param in the error', () => {
    const planted = `PLANTED${inventToken(1512, 20)}`;
    const error = decodeFailure(fileWith(ticketsWith({ credential_param: `${planted}!` })));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue('sources[1].credential_param', 'invalid_value')]);
    expectNoEcho(error, [planted]);
  });

  it('does not repeat a pasted value in credential_param', () => {
    // Someone pastes the key itself where its parameter name belongs: 40 letters and digits is
    // too long a name, and the error must not carry it.
    const pasted = inventToken(1513, 40);
    const error = decodeFailure(fileWith(ticketsWith({ credential_param: pasted })));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue('sources[1].credential_param', 'invalid_value')]);
    expectNoEcho(error, [pasted]);
  });
});

// ---------------------------------------------------------------------------------------
// Rule 2: the address of a keyed source.
// ---------------------------------------------------------------------------------------

describe('the url of a keyed source (criterion 1, rule 2)', () => {
  const insecure: ReadonlyArray<readonly [string, string]> = [
    ['an http address', 'http://tickets.larkfield.example/api/v2/events?size=20'],
    ['an http address with a port', 'http://tickets.larkfield.example:8080/api/v2/events'],
  ];
  for (const [name, url] of insecure) {
    it(`${name} is invalid_value at its url`, () => {
      expectRejected(fileWith(ticketsWith({ url })), [issue('sources[1].url', 'invalid_value')]);
    });
  }

  it('the same http address without a credential still decodes, as in 0008', () => {
    const url = 'http://tickets.larkfield.example/api/v2/events?size=20';
    const plain = ticketsWith({ url, credential_env: undefined, credential_param: undefined });
    expect(decodeSuccess(fileWith(plain)).sources[1]?.url).toBe(url);
  });

  const carrying: ReadonlyArray<readonly [string, string, string]> = [
    ['the name with a value', 'client', 'https://tickets.larkfield.example/api?client=web&size=5'],
    ['the name last', 'client', 'https://tickets.larkfield.example/api?size=5&client=web'],
    ['the name with no value', 'client', 'https://tickets.larkfield.example/api?size=5&client'],
    ['the name with an empty value', 'client', 'https://tickets.larkfield.example/api?client='],
    ['the name percent-encoded', 'client', 'https://tickets.larkfield.example/api?cli%65nt=web'],
    [
      'a hyphenated name percent-encoded',
      'lookup-ref',
      'https://tickets.larkfield.example/api?size=5&lookup%2Dref=7',
    ],
    [
      'an underscored name in capitals, encoded',
      'Ref_No',
      'https://tickets.larkfield.example/api?%52ef%5FNo=7',
    ],
    // Letter case is not regarded: 0015, added after the review.
    ['the name in another case', 'client', 'https://tickets.larkfield.example/api?Client=web'],
    ['the name in capitals', 'client', 'https://tickets.larkfield.example/api?size=5&CLIENT=1'],
    [
      'a capitalised name in lower case',
      'Ref_No',
      'https://tickets.larkfield.example/api?ref_no=7',
    ],
    [
      'another case, percent-encoded',
      'client',
      'https://tickets.larkfield.example/api?%43lient=web',
    ],
  ];
  for (const [name, param, url] of carrying) {
    it(`an address that already carries ${name} is invalid_value at credential_param`, () => {
      expectRejected(fileWith(ticketsWith({ url, credential_param: param })), [
        issue('sources[1].credential_param', 'invalid_value'),
      ]);
    });
  }

  it('does not repeat the address or its query in that error', () => {
    const value = inventToken(1514, 24);
    const url = `https://tickets.larkfield.example/api?client=${value}`;
    const error = decodeFailure(fileWith(ticketsWith({ url, credential_param: 'client' })));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue('sources[1].credential_param', 'invalid_value')]);
    expectNoEcho(error, [value, url]);
  });
});

describe('a keyed source has no next paging (criterion 1, rule 2)', () => {
  it('next with max_pages on a keyed source is invalid_value at json.next', () => {
    const json = { ...TICKETS_JSON, next: 'next', max_pages: 10 };
    expectRejected(fileWith(ticketsWith({ json })), [
      issue('sources[1].json.next', 'invalid_value'),
    ]);
  });

  it('the same paged mapping without a credential still decodes, as in 0010', () => {
    const json = { ...TICKETS_JSON, next: 'next', max_pages: 10 };
    const plain = ticketsWith({ json, credential_env: undefined, credential_param: undefined });
    expect(mappingOf(decodeSuccess(fileWith(plain)).sources[1])['maxPages']).toBe(10);
  });
});

// ---------------------------------------------------------------------------------------
// Rule 6: url_template.
// ---------------------------------------------------------------------------------------

describe('url_template decodes (criterion 1, rule 6)', () => {
  it("decodes the note's example to urlTemplate, kept as written", () => {
    const decoded = decodeSuccess(fileWith(CLIPS));
    const source = decoded.sources[1];
    expect(fieldOf(source, 'credentialParam')).toBe('key');
    expect(mappingOf(source)).toEqual({
      items: 'items',
      key: 'clip_id',
      title: 'heading',
      text: 'summary',
      urlTemplate: 'https://video.example/watch?v={key}',
      publishedAtIsUtc: false,
    });
    expect(Object.keys(mappingOf(source))).not.toContain('url_template');
    expect(Object.keys(mappingOf(source))).not.toContain('url');
  });

  const accepted: ReadonlyArray<readonly [string, string]> = [
    ['in the path', 'https://video.example/clips/{key}/about'],
    ['at the end of the path', 'https://video.example/c/{key}'],
    ['with a port and another parameter', 'https://video.example:8443/watch?list=7&v={key}'],
    ['as part of a path segment', 'https://video.example/c/clip-{key}.html'],
  ];
  for (const [name, template] of accepted) {
    it(`accepts {key} ${name}`, () => {
      const decoded = decodeSuccess(fileWith(clipsJsonWith({ url_template: template })));
      expect(mappingOf(decoded.sources[1])['urlTemplate']).toBe(template);
    });
  }

  it('accepts url_template on a json-api source with no credential', () => {
    const plain = patched(clipsJsonWith({}), {
      credential_env: undefined,
      credential_param: undefined,
    });
    const decoded = decodeSuccess(fileWith(plain));
    expect(mappingOf(decoded.sources[1])['urlTemplate']).toBe(CLIPS_JSON['url_template']);
    expect(decoded.sources[1]).not.toHaveProperty('credentialParam');
  });

  it('leaves urlTemplate absent on a mapping that does not name it', () => {
    const decoded = decodeSuccess(fileWith(TICKETS));
    expect(Object.keys(mappingOf(decoded.sources[1]))).not.toContain('urlTemplate');
  });
});

describe('url_template is refused with the fixed path and code (criterion 1, rule 6)', () => {
  const path = 'sources[1].json.url_template';

  it('beside url: invalid_value at url_template', () => {
    expectRejected(fileWith(clipsJsonWith({ url: 'link' })), [issue(path, 'invalid_value')]);
  });

  const noSingleKey: ReadonlyArray<readonly [string, string]> = [
    ['no {key}', 'https://video.example/watch'],
    ['{key} twice', 'https://video.example/c/{key}?v={key}'],
    ['{key} three times', 'https://video.example/{key}/{key}/{key}'],
    ['{KEY} in capitals only', 'https://video.example/watch?v={KEY}'],
    ['{ key } with spaces only', 'https://video.example/watch?v={ key }'],
    ['an unclosed {key', 'https://video.example/watch?v={key'],
  ];
  for (const [name, template] of noSingleKey) {
    it(`${name} is invalid_value`, () => {
      expectRejected(fileWith(clipsJsonWith({ url_template: template })), [
        issue(path, 'invalid_value'),
      ]);
    });
  }

  // The note requires an https address but names no code for one that is not; the path is
  // fixed, the code is one of the two the address rules use.
  const notHttps: ReadonlyArray<readonly [string, string]> = [
    ['http', 'http://video.example/watch?v={key}'],
    ['ftp', 'ftp://video.example/watch?v={key}'],
    ['no scheme', 'video.example/watch?v={key}'],
    ['a relative address', '/watch?v={key}'],
    ['a javascript address', 'javascript:go("{key}")'],
    ['the empty string', ''],
  ];
  for (const [name, template] of notHttps) {
    it(`a template that is ${name}, not https, is refused at url_template`, () => {
      expectOneIssueAt(fileWith(clipsJsonWith({ url_template: template })), path, [
        'invalid_value',
        'not_http_url',
      ]);
    });
  }

  const wrongType: ReadonlyArray<unknown> = [7, null, true, ['https://video.example/{key}'], {}];
  for (const value of wrongType) {
    it(`${show(value)} is wrong_type`, () => {
      expectRejected(fileWith(clipsJsonWith({ url_template: value })), [issue(path, 'wrong_type')]);
    });
  }

  it('camelCase urlTemplate is an unknown key', () => {
    const json = patched(CLIPS_JSON, {
      url_template: undefined,
      urlTemplate: 'https://video.example/watch?v={key}',
    });
    const error = decodeFailure(fileWith({ ...CLIPS, json }));
    expectWellFormedConfigError(error);
    expect(error.issues).toContainEqual(issue('sources[1].json.<unknown>', 'unknown_key'));
  });

  it('does not repeat a refused template in the error', () => {
    const planted = `PLANTED${inventToken(1515, 16)}`;
    const template = `http://video.example/${planted}?v={key}`;
    const error = decodeFailure(fileWith(clipsJsonWith({ url_template: template })));
    expectWellFormedConfigError(error);
    expect(error.issues.map((i) => i.path)).toEqual([path]);
    expectNoEcho(error, [planted, template]);
  });

  it('does not repeat a template with no {key} in the error', () => {
    const planted = `PLANTED${inventToken(1516, 16)}`;
    const template = `https://video.example/${planted}`;
    const error = decodeFailure(fileWith(clipsJsonWith({ url_template: template })));
    expect(error.issues).toEqual([issue(path, 'invalid_value')]);
    expectNoEcho(error, [planted, template]);
  });
});
