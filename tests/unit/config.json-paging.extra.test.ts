// Cases of docs/decisions/0010 (configuration) that tests/unit/config.json-paging.test.ts
// leaves open: the https rule reads the parsed scheme, so an upper-case `HTTP://` address is
// refused as well, and an address that is already refused adds no second issue at json.next.
// Every host is under .example; every name is invented.
import { describe, expect, it } from '@effect/vitest';

import type { ConfigIssue } from '../../src/domain/config.js';
import {
  decodeFailure,
  decodeSuccess,
  expectWellFormedConfigError,
} from '../support/config-checks.js';

const pagedSource = (url: string): Record<string, unknown> => ({
  id: 'src-paged',
  status: 'active',
  adapter: 'json-api',
  url,
  cadence_minutes: 60,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  json: { items: 'data', key: 'id', title: 'title', next: 'links.next', max_pages: 5 },
});

const fileWith = (url: string): Record<string, unknown> => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [pagedSource(url)],
});

const expectRejected = (url: string, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(fileWith(url));
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
};

describe('next on a source whose address is not https (0010)', () => {
  it('an upper-case HTTP scheme is still http: next is refused', () => {
    expectRejected('HTTP://listings.brackenford.example/api/events', [
      { path: 'sources[0].json.next', code: 'invalid_value' },
    ]);
  });

  it('an upper-case HTTPS scheme is https: next is accepted', () => {
    const url = 'HTTPS://listings.brackenford.example/api/events';
    expect(decodeSuccess(fileWith(url)).sources[0]?.json?.next).toBe('links.next');
  });

  for (const url of ['listings.brackenford.example/api/events', 'ftp://listings.example/x']) {
    it(`an address that is not an http address is refused at url alone: ${url}`, () => {
      expectRejected(url, [{ path: 'sources[0].url', code: 'not_http_url' }]);
    });
  }
});
