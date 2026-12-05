// The entry point's options: docs/decisions/0013, part A ("Selection") and rule 6, on top of
// docs/decisions/0007 ("Entry point"). `optionsFrom(args, env)` reads the arguments after the
// file and the environment, and gives the options for `program`, or null when they are refused
// (the entry point then exits with code 2, as tests/integration/main.extra.test.ts shows).
//
// From 0007: `root` is CIVIC_PRIVATE_DIR as given; `dryRun` is set by the one argument
// `--dry-run` or by CIVIC_DRY_RUN=1; another argument, a second argument, or a CIVIC_DRY_RUN other
// than 0 or 1 is refused.
// From 0013: CIVIC_ADAPTERS is a comma-separated list of adapter names with no spaces; unset or
// empty means `adapters` is absent (every adapter except rendered-page). An unknown name, an empty
// element or a repeated name is refused, like a bad CIVIC_DRY_RUN.
//
// Every value is invented; nothing here reads the real environment.
import { describe, expect, it } from '@effect/vitest';

import type { AdapterType } from '../../src/domain/config.js';
import { optionsFrom, type MainOptions } from '../../src/main.js';

type Env = Readonly<Record<string, string | undefined>>;

const ROOT = '/srv/collector/private-checkout';
const BASE: Env = { CIVIC_PRIVATE_DIR: ROOT };

const options = (args: ReadonlyArray<string>, extra: Env = {}): MainOptions | null =>
  optionsFrom(args, { ...BASE, ...extra });

/** The adapters of accepted options, sorted, so the check does not depend on their order. */
const adaptersOf = (result: MainOptions | null): ReadonlyArray<string> | undefined => {
  expect(result, 'the options are accepted').not.toBeNull();
  const list = result?.adapters;
  return list === undefined ? undefined : [...list].sort((a, b) => a.localeCompare(b));
};

describe('the existing options of 0007', () => {
  it('no argument and no CIVIC_DRY_RUN: the root, not a dry run, no adapters', () => {
    const result = options([]);
    expect(result).toEqual({ root: ROOT, dryRun: false });
    expect(result?.adapters).toBeUndefined();
  });

  it('--dry-run is a dry run', () => {
    expect(options(['--dry-run'])).toEqual({ root: ROOT, dryRun: true });
  });

  it('CIVIC_DRY_RUN=1 is a dry run', () => {
    expect(options([], { CIVIC_DRY_RUN: '1' })).toEqual({ root: ROOT, dryRun: true });
  });

  it('CIVIC_DRY_RUN=0 is not a dry run', () => {
    expect(options([], { CIVIC_DRY_RUN: '0' })).toEqual({ root: ROOT, dryRun: false });
  });

  it('the root is CIVIC_PRIVATE_DIR as given', () => {
    const root = '/srv/other-checkout';
    expect(optionsFrom([], { CIVIC_PRIVATE_DIR: root })?.root).toBe(root);
  });

  it('does not change the environment it is given', () => {
    const before = { ...BASE, CIVIC_DRY_RUN: '1', CIVIC_ADAPTERS: 'feed' };
    const env: Env = { ...before };
    optionsFrom(['--dry-run'], env);
    expect(env).toEqual(before);
  });

  const refused: ReadonlyArray<readonly [string, ReadonlyArray<string>, Env]> = [
    ['an unknown argument', ['--dry-runs'], {}],
    ['a second argument after --dry-run', ['--dry-run', 'now'], {}],
    ['an argument that names adapters', ['--adapters=feed'], {}],
    ['a CIVIC_DRY_RUN of yes', [], { CIVIC_DRY_RUN: 'yes' }],
    ['a CIVIC_DRY_RUN of true', [], { CIVIC_DRY_RUN: 'true' }],
    ['a CIVIC_DRY_RUN of 2', [], { CIVIC_DRY_RUN: '2' }],
  ];
  for (const [label, args, extra] of refused) {
    it(`${label} is refused`, () => {
      expect(options(args, extra)).toBeNull();
    });
  }
});

describe('CIVIC_ADAPTERS absent: the default selection (0013, rule 6)', () => {
  it('unset gives no adapters', () => {
    expect(adaptersOf(options([]))).toBeUndefined();
  });

  it('set to undefined gives no adapters', () => {
    expect(adaptersOf(options([], { CIVIC_ADAPTERS: undefined }))).toBeUndefined();
  });

  it('empty gives no adapters', () => {
    const result = options([], { CIVIC_ADAPTERS: '' });
    expect(result).toEqual({ root: ROOT, dryRun: false });
    expect(adaptersOf(result)).toBeUndefined();
  });

  it('empty with --dry-run: a dry run with no adapters', () => {
    const result = options(['--dry-run'], { CIVIC_ADAPTERS: '' });
    expect(result).toEqual({ root: ROOT, dryRun: true });
    expect(adaptersOf(result)).toBeUndefined();
  });
});

describe('CIVIC_ADAPTERS accepted (0013, "Selection")', () => {
  const ALL: ReadonlyArray<AdapterType> = ['json-api', 'feed', 'page', 'rendered-page'];

  for (const name of ALL) {
    it(`the one name ${name}`, () => {
      const result = options([], { CIVIC_ADAPTERS: name });
      expect(result).toMatchObject({ root: ROOT, dryRun: false });
      expect(adaptersOf(result)).toEqual([name]);
    });
  }

  it('rendered-page alone, as the second workflow gives it', () => {
    const result = options([], { CIVIC_ADAPTERS: 'rendered-page' });
    expect(result).toEqual({ root: ROOT, dryRun: false, adapters: ['rendered-page'] });
  });

  const several: ReadonlyArray<string> = [
    'feed,page',
    'page,feed',
    'json-api,feed,page',
    'rendered-page,feed',
    'json-api,feed,page,rendered-page',
  ];
  for (const value of several) {
    it(`several names: ${value}`, () => {
      const result = options([], { CIVIC_ADAPTERS: value });
      expect(adaptersOf(result)).toEqual(value.split(',').sort((a, b) => a.localeCompare(b)));
    });
  }

  it('the list keeps each name once and nothing else', () => {
    const result = options([], { CIVIC_ADAPTERS: 'json-api,feed,page,rendered-page' });
    const list = result?.adapters ?? [];
    expect(list).toHaveLength(4);
    expect(new Set(list).size).toBe(4);
  });

  it('with --dry-run: both are kept', () => {
    const result = options(['--dry-run'], { CIVIC_ADAPTERS: 'feed,page' });
    expect(result).toMatchObject({ root: ROOT, dryRun: true });
    expect(adaptersOf(result)).toEqual(['feed', 'page']);
  });

  it('with CIVIC_DRY_RUN=1: both are kept', () => {
    const result = options([], { CIVIC_DRY_RUN: '1', CIVIC_ADAPTERS: 'rendered-page' });
    expect(result).toMatchObject({ root: ROOT, dryRun: true });
    expect(adaptersOf(result)).toEqual(['rendered-page']);
  });
});

describe('CIVIC_ADAPTERS refused: optionsFrom gives null (0013, "Selection")', () => {
  const refused: ReadonlyArray<readonly [string, string]> = [
    ['an unknown name', 'rss'],
    ['an unknown name beside a known one', 'feed,email'],
    ['the name of a browser', 'browser'],
    ['an empty element in the middle', 'feed,,page'],
    ['a leading comma', ',feed'],
    ['a trailing comma', 'feed,'],
    ['a comma alone', ','],
    ['two commas', ',,'],
    ['a repeated name', 'feed,feed'],
    ['a repeated name apart', 'page,feed,page'],
    ['a repeated rendered-page', 'rendered-page,rendered-page'],
    ['a space after a comma', 'feed, page'],
    ['a space before a comma', 'feed ,page'],
    ['a leading space', ' feed'],
    ['a trailing space', 'feed '],
    ['a space alone', ' '],
    ['a tab', 'feed\tpage'],
    ['a newline', 'feed\npage'],
    ['wrong case', 'Feed'],
    ['capitals', 'RENDERED-PAGE'],
    ['an underscore for the hyphen', 'rendered_page'],
    ['a shortened name', 'rendered'],
    ['json without -api', 'json'],
    ['another separator', 'feed;page'],
    ['a space as separator', 'feed page'],
    ['a quoted name', '"feed"'],
    ['a JSON list', '["feed"]'],
  ];
  for (const [label, value] of refused) {
    it(`${label}: ${JSON.stringify(value)}`, () => {
      expect(options([], { CIVIC_ADAPTERS: value })).toBeNull();
    });
  }

  it('a bad list is refused with --dry-run too', () => {
    expect(options(['--dry-run'], { CIVIC_ADAPTERS: 'feed,,page' })).toBeNull();
  });

  it('a good list does not save a bad argument or a bad CIVIC_DRY_RUN', () => {
    expect(options(['--dry-runs'], { CIVIC_ADAPTERS: 'feed' })).toBeNull();
    expect(options([], { CIVIC_ADAPTERS: 'feed', CIVIC_DRY_RUN: 'yes' })).toBeNull();
  });
});
