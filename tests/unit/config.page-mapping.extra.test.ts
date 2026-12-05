// Edge cases of the page object (docs/decisions/0011) that the implementation settled beyond
// the test author's cases: a selector's length is counted in characters (code points), not
// UTF-16 units, and a page object on a source whose adapter did not decode is still checked,
// as the json object is. Every host is under .example; every name is invented.
import { describe, expect, it } from '@effect/vitest';

import type { ConfigIssue } from '../../src/domain/config.js';
import {
  decodeFailure,
  decodeSuccess,
  expectWellFormedConfigError,
  isRecord,
} from '../support/config-checks.js';

type Raw = Readonly<Record<string, unknown>>;

const pageSource = (page: unknown, adapter: unknown = 'page'): Raw => ({
  id: 'src-005',
  status: 'active',
  adapter,
  url: 'https://club.lakemoor.example/events/',
  cadence_minutes: 60,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  page,
});

const fileWith = (source: Raw): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [source],
});

const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
};

/** A letter outside the Basic Multilingual Plane: one character, two UTF-16 units. */
const ASTRAL = '\u{1D49C}';

describe('selector length is counted in characters', () => {
  it('accepts 200 characters that take 400 UTF-16 units', () => {
    const selector = ASTRAL.repeat(200);
    expect(selector.length).toBe(400);
    const decoded = decodeSuccess(fileWith(pageSource({ container: selector, item: 'li' })));
    const page: unknown = isRecord(decoded.sources[0]) ? decoded.sources[0]['page'] : undefined;
    expect(isRecord(page) ? page['container'] : undefined).toBe(selector);
  });

  it('refuses 201 such characters', () => {
    expectRejected(fileWith(pageSource({ container: ASTRAL.repeat(201), item: 'li' })), [
      { path: 'sources[0].page.container', code: 'invalid_value' },
    ]);
  });

  it('refuses 150 such characters followed by 51 plain ones (201 characters)', () => {
    const selector = `${ASTRAL.repeat(150)}${'x'.repeat(51)}`;
    expectRejected(fileWith(pageSource({ container: 'ul', item: selector })), [
      { path: 'sources[0].page.item', code: 'invalid_value' },
    ]);
  });
});

describe('a page object beside an adapter that did not decode', () => {
  it('is still checked, and both faults are reported', () => {
    expectRejected(fileWith(pageSource({ container: '', item: 'li' }, 'scraper')), [
      { path: 'sources[0].adapter', code: 'invalid_value' },
      { path: 'sources[0].page.container', code: 'invalid_value' },
    ]);
  });

  it('adds no issue of its own when it is valid', () => {
    expectRejected(fileWith(pageSource({ container: 'ul', item: 'li' }, 'scraper')), [
      { path: 'sources[0].adapter', code: 'invalid_value' },
    ]);
  });
});
