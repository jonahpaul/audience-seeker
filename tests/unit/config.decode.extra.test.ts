// Decisions on edge cases in docs/decisions/0001 that were settled after the first tests:
// word splitting of query parameter names, parameters without `=`, percent-encoded names,
// an empty fragment, the letter case of the scheme, two defects in one URL, names whose
// letters alone hold a credential word, numeric-offset zones, duplicate ids of an invalid
// shape, and input that makes decoding fail internally (C01, C23).
// Every host is under .example; credential-shaped values are assembled at run time.
import { describe, expect, it } from '@effect/vitest';
import { Result } from 'effect';

import { decodeSourcesConfig, type ConfigIssue } from '../../src/domain/config.js';
import {
  decodeFailure,
  decodeSuccess,
  expectNoEcho,
  expectWellFormedConfigError,
  failureOf,
  inventToken,
} from '../support/config-checks.js';

const HOST_AND_PATH = 'desk.lakemoor.example/feed.xml';
const URL_PATH = 'sources[0].url';

/** A valid file with one source whose url is the one given. */
const configWithUrl = (url: string): Record<string, unknown> => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [
    {
      id: 'src-x1',
      status: 'active',
      adapter: 'feed',
      url,
      cadence_minutes: 30,
      authority: 'secondary',
      role_titles_apply: false,
    },
  ],
});

const expectUrlIssues = (url: string, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(configWithUrl(url));
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
};

const expectUrlKept = (url: string): void => {
  expect(decodeSuccess(configWithUrl(url)).sources[0]?.url).toBe(url);
};

describe('a digit separates the words of a parameter name', () => {
  const rejected: ReadonlyArray<readonly [string, string]> = [
    ['key2', 'key'],
    ['api_key2', 'api | key'],
    ['2token', 'token'],
  ];
  rejected.forEach(([name, words], index) => {
    it(`rejects ${name}=… (${words}) and does not repeat the value`, () => {
      const value = inventToken(500 + index);
      const url = `https://${HOST_AND_PATH}?${name}=${value}`;
      const error = decodeFailure(configWithUrl(url));
      expectWellFormedConfigError(error);
      expect(error.issues).toEqual([{ path: URL_PATH, code: 'url_has_credentials' }]);
      expectNoEcho(error, [value, url]);
    });
  });

  // Neighbours: a credential word inside a longer word is still not a word of the name.
  for (const name of ['monkey2', 'page2', 'keys2', 'v2signed']) {
    it(`accepts ${name}=…`, () => {
      expectUrlKept(`https://${HOST_AND_PATH}?${name}=lakemoor-notes`);
    });
  }
});

describe('a run of capitals splits before the capital that starts a lowercase word', () => {
  // APIKey, XAuthToken and OAuthSig are named in the decision. The last three are found
  // only by the split before the capital: without it they read mykey, xauth and httpauth.
  const rejected: ReadonlyArray<readonly [string, string]> = [
    ['APIKey', 'API | Key'],
    ['XAuthToken', 'X | Auth | Token'],
    ['OAuthSig', 'O | Auth | Sig'],
    ['MYKey', 'MY | Key'],
    ['XAuth', 'X | Auth'],
    ['HTTPAuth', 'HTTP | Auth'],
  ];
  rejected.forEach(([name, words], index) => {
    it(`rejects ${name}=… (${words}) and does not repeat the value`, () => {
      const value = inventToken(520 + index);
      const url = `https://${HOST_AND_PATH}?${name}=${value}`;
      const error = decodeFailure(configWithUrl(url));
      expectWellFormedConfigError(error);
      expect(error.issues).toEqual([{ path: URL_PATH, code: 'url_has_credentials' }]);
      expectNoEcho(error, [value, url]);
    });
  });

  // Neighbours: API | Version, KEYBOARD, Authored, XMLDesign.
  for (const name of ['APIVersion', 'KEYBOARD', 'Authored', 'XMLDesign']) {
    it(`accepts ${name}=…`, () => {
      expectUrlKept(`https://${HOST_AND_PATH}?${name}=lakemoor-notes`);
    });
  }
});

describe('parameters without = and percent-encoded names', () => {
  it('rejects a parameter that has a name and no =, without repeating the URL', () => {
    const value = inventToken(540);
    const url = `https://${HOST_AND_PATH}?ref=${value}&token`;
    const error = decodeFailure(configWithUrl(url));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([{ path: URL_PATH, code: 'url_has_credentials' }]);
    expectNoEcho(error, [value, url]);
  });

  it('rejects a lone credential-like name as the whole query', () => {
    expectUrlIssues(`https://${HOST_AND_PATH}?token`, [
      { path: URL_PATH, code: 'url_has_credentials' },
    ]);
  });

  it('accepts a harmless parameter without =', () => {
    expectUrlKept(`https://${HOST_AND_PATH}?page=2&preview`);
  });

  it('rejects a percent-encoded credential-like name and does not repeat the value', () => {
    const value = inventToken(541);
    const encodedName = ['api', '%5F', 'key'].join('');
    const url = `https://${HOST_AND_PATH}?page=1&${encodedName}=${value}`;
    const error = decodeFailure(configWithUrl(url));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([{ path: URL_PATH, code: 'url_has_credentials' }]);
    expectNoEcho(error, [value, url]);
  });

  it('rejects a name whose letters are percent-encoded', () => {
    // %74%6F%6B%65%6E decodes to the word token.
    const value = inventToken(542);
    const url = `https://${HOST_AND_PATH}?%74%6F%6B%65%6E=${value}`;
    const error = decodeFailure(configWithUrl(url));
    expect(error.issues).toEqual([{ path: URL_PATH, code: 'url_has_credentials' }]);
    expectNoEcho(error, [value, url]);
  });

  it('accepts a percent-encoded harmless name, keeping the URL as written', () => {
    expectUrlKept(`https://${HOST_AND_PATH}?design%5Fid=7`);
  });
});

describe('fragments and the scheme', () => {
  it('reports a URL ending in # as invalid_value', () => {
    expectUrlIssues(`https://${HOST_AND_PATH}#`, [{ path: URL_PATH, code: 'invalid_value' }]);
  });

  it('reports a URL whose query ends in # as invalid_value', () => {
    expectUrlIssues(`https://${HOST_AND_PATH}?page=2#`, [
      { path: URL_PATH, code: 'invalid_value' },
    ]);
  });

  it('accepts the same URL without the #', () => {
    expectUrlKept(`https://${HOST_AND_PATH}?page=2`);
  });

  it('accepts an uppercase scheme and keeps it as written', () => {
    expectUrlKept(`HTTPS://${HOST_AND_PATH}`);
  });

  it('accepts a mixed-case http scheme and keeps it as written', () => {
    expectUrlKept(`Http://${HOST_AND_PATH}?page=2`);
  });

  it('still rejects an uppercase scheme that is not http or https', () => {
    expectUrlIssues(`FTP://${HOST_AND_PATH}`, [{ path: URL_PATH, code: 'not_http_url' }]);
  });
});

describe('different defects in one URL each report their own code', () => {
  it('reports a fragment and a credential-like parameter together, without echo', () => {
    const value = inventToken(560);
    const url = `https://${HOST_AND_PATH}?access_token=${value}#latest`;
    const error = decodeFailure(configWithUrl(url));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([
      { path: URL_PATH, code: 'invalid_value' },
      { path: URL_PATH, code: 'url_has_credentials' },
    ]);
    expectNoEcho(error, [value, url]);
  });

  it('reports a fragment and a user name together', () => {
    const user = inventToken(561, 12);
    const url = `https://${user}@${HOST_AND_PATH}#latest`;
    const error = decodeFailure(configWithUrl(url));
    expect(error.issues).toEqual([
      { path: URL_PATH, code: 'invalid_value' },
      { path: URL_PATH, code: 'url_has_credentials' },
    ]);
    expectNoEcho(error, [user, url]);
  });

  it('reports only not_http_url for a non-http URL with a fragment and credentials', () => {
    const value = inventToken(562);
    const url = `ftp://${HOST_AND_PATH}?api_key=${value}#latest`;
    const error = decodeFailure(configWithUrl(url));
    expect(error.issues).toEqual([{ path: URL_PATH, code: 'not_http_url' }]);
    expectNoEcho(error, [value, url]);
  });
});

const credentialParamCase = (name: string, seed: number): void => {
  it(`rejects ${name}=… and does not repeat the value`, () => {
    const value = inventToken(seed);
    const url = `https://${HOST_AND_PATH}?page=1&${name}=${value}`;
    const error = decodeFailure(configWithUrl(url));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([{ path: URL_PATH, code: 'url_has_credentials' }]);
    expectNoEcho(error, [value, url]);
  });
};

describe('after percent-decoding, +, whitespace, [ and ] separate words', () => {
  const names: ReadonlyArray<string> = [
    'api+key', // api | key
    'access+token', // access | token
    'X+Auth', // X | Auth
    'api+Key', // api | Key
    'api%2Bkey', // api+key: api | key
    'api%20key', // api key: api | key
    'auth[token]', // auth | token
    'user[password]', // user | password
    'api_key[]', // api | key
    'api%09key', // a tab: api | key
  ];
  names.forEach((name, index) => {
    credentialParamCase(name, 600 + index);
  });

  // Neighbours: the separators do not create a credential word where there is none.
  for (const name of ['sort+order', 'filter[author]', 'tags[]', 'page%20size']) {
    it(`accepts ${name}=…, keeping the URL as written`, () => {
      expectUrlKept(`https://${HOST_AND_PATH}?${name}=lakemoor-notes`);
    });
  }
});

describe('a name with a word that contains a credential string is credential-like', () => {
  const names: ReadonlyArray<string> = [
    'accesstoken',
    'authtoken',
    'apitoken',
    'secretkey',
    'clientsecret',
    'privatekey',
    'sessiontoken',
    'ACCESSTOKEN',
    'oauth',
    'my-credential9', // my | credential
    'noauthor', // one word, and n-oauth-or contains oauth
    // The accepted false positive: a harmless single word that contains secret.
    'secretary',
  ];
  names.forEach((name, index) => {
    credentialParamCase(name, 620 + index);
  });

  // token on its own is not in the list, and the words of these names are harmless. The
  // check is made inside each word, never across a separator: demo_author is demo | author,
  // even though demoauthor contains oauth, and pass_word is pass | word.
  const accepted: ReadonlyArray<string> = [
    'tokenizer',
    'author',
    'keyword',
    'design',
    'tokens',
    'passage',
    'pass_word',
    'demo_author',
    'photo_author',
    'info_author',
  ];
  for (const name of accepted) {
    it(`accepts ${name}=…`, () => {
      expectUrlKept(`https://${HOST_AND_PATH}?${name}=lakemoor-notes`);
    });
  }
});

describe('; separates query parameters', () => {
  it('rejects ?page=1;api_key=… and does not repeat the value', () => {
    const value = inventToken(641);
    const url = `https://${HOST_AND_PATH}?page=1;api_key=${value}`;
    const error = decodeFailure(configWithUrl(url));
    expect(error.issues).toEqual([{ path: URL_PATH, code: 'url_has_credentials' }]);
    expectNoEcho(error, [value, url]);
  });

  it('accepts ?page=1;sort=asc', () => {
    expectUrlKept(`https://${HOST_AND_PATH}?page=1;sort=asc`);
  });
});

describe('time_zone is a zone name, not a numeric offset', () => {
  for (const zone of ['+05:00', '-03:00', '+0530', '-12']) {
    it(`rejects ${zone} as invalid_time_zone`, () => {
      const error = decodeFailure({ tick_minutes: 30, time_zone: zone, sources: [] });
      expectWellFormedConfigError(error);
      expect(error.issues).toEqual([{ path: 'time_zone', code: 'invalid_time_zone' }]);
    });
  }

  it('accepts Etc/GMT+5, a zone name with a sign inside it', () => {
    expect(decodeSuccess({ tick_minutes: 30, time_zone: 'Etc/GMT+5', sources: [] }).timeZone).toBe(
      'Etc/GMT+5',
    );
  });
});

describe('only ids with a valid shape are compared for duplicates', () => {
  const sourceWithId = (id: string): Record<string, unknown> => ({
    id,
    status: 'active',
    adapter: 'feed',
    url: `https://${HOST_AND_PATH}`,
    cadence_minutes: 30,
    authority: 'secondary',
    role_titles_apply: false,
  });
  const configWithIds = (ids: ReadonlyArray<string>): Record<string, unknown> => ({
    tick_minutes: 30,
    time_zone: 'Etc/UTC',
    sources: ids.map(sourceWithId),
  });

  it('reports invalid_value twice and no duplicate_id for a repeated invalid id', () => {
    const error = decodeFailure(configWithIds(['Bad_Id', 'Bad_Id']));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([
      { path: 'sources[0].id', code: 'invalid_value' },
      { path: 'sources[1].id', code: 'invalid_value' },
    ]);
  });

  it('still reports duplicate_id for a repeated valid id', () => {
    expect(decodeFailure(configWithIds(['src-y1', 'src-y1'])).issues).toEqual([
      { path: 'sources[1].id', code: 'duplicate_id' },
    ]);
  });
});

describe('input that makes decoding fail internally', () => {
  const ROOT_ONLY: ReadonlyArray<ConfigIssue> = [{ path: '', code: 'wrong_type' }];

  it('returns the not-an-object issue for a revoked proxy', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const result = decodeSourcesConfig(proxy);
    expect(Result.isFailure(result)).toBe(true);
    const error = failureOf(result);
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual(ROOT_ONLY);
  });

  const throwingGetter = (planted: string): PropertyDescriptor => ({
    enumerable: true,
    get(): never {
      throw new Error(`lakemoor getter failed near ${planted}`);
    },
  });

  it('returns the not-an-object issue, and nothing from the error, for a top-level getter', () => {
    const planted = inventToken(660);
    const input = Object.defineProperty(
      { time_zone: 'Etc/UTC', sources: [] },
      'tick_minutes',
      throwingGetter(planted),
    );
    const result = decodeSourcesConfig(input);
    expect(Result.isFailure(result)).toBe(true);
    const error = failureOf(result);
    expect(error.issues).toEqual(ROOT_ONLY);
    expectNoEcho(error, [planted]);
  });

  it('does the same for a getter inside a source', () => {
    const planted = inventToken(661);
    const source = Object.defineProperty(
      {
        id: 'src-z1',
        status: 'active',
        adapter: 'feed',
        cadence_minutes: 30,
        authority: 'secondary',
        role_titles_apply: false,
      },
      'url',
      throwingGetter(planted),
    );
    const result = decodeSourcesConfig({
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [source],
    });
    const error = failureOf(result);
    expect(error.issues).toEqual(ROOT_ONLY);
    expectNoEcho(error, [planted]);
  });
});
