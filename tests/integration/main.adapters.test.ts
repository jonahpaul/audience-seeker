// The entry point passes the adapter selection to the run: docs/decisions/0013, part A,
// acceptance criterion 4 ("The run selects by CIVIC_ADAPTERS"). `program` gets `adapters` from
// `optionsFrom` (tests/unit/main.options.test.ts); absent means every adapter except
// rendered-page. Each case is a dry run over a temporary folder holding an invented
// configuration, with the test fetcher and a collecting log sink, so nothing is written and no
// request leaves the process. No Renderer is provided: `program` must not need one.
//
// Clock: DAY_1 is 2026-03-14T20:00:00Z, as in tests/integration/main.test.ts. Every value is
// invented; hosts are under .example.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import type { AdapterType } from '../../src/domain/config.js';
import { program, type MainOptions } from '../../src/main.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  linesOf,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

type FileEntry = readonly [path: string, text: string];

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);

const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const CLUB_URL = 'https://club.varrowick.example/events/';
const PERMITS_URL = 'https://permits.harborvale.example/list';

const SOURCES = {
  tick_minutes: 30,
  time_zone: 'Etc/GMT-10',
  sources: [
    {
      id: 'src-news',
      status: 'active',
      adapter: 'feed',
      url: NEWS_URL,
      cadence_minutes: 30,
      authority: 'major_news',
      role_titles_apply: false,
    },
    {
      id: 'src-club',
      status: 'active',
      adapter: 'page',
      url: CLUB_URL,
      cadence_minutes: 30,
      authority: 'organizer_first_party',
      role_titles_apply: false,
      page: { container: 'main .event-list', item: 'article.event', title: 'h3', link: 'a.more' },
    },
    {
      id: 'src-permits',
      status: 'active',
      adapter: 'rendered-page',
      url: PERMITS_URL,
      cadence_minutes: 360,
      authority: 'permit',
      role_titles_apply: true,
      page: { container: 'table.list', item: 'tr.entry', title: 'td.title', link: 'a' },
      render: { wait_for: 'table.list tr.entry' },
    },
  ],
};

const configFiles = (): Array<FileEntry> => [
  ['config/sources.json', `${JSON.stringify(SOURCES, null, 2)}\n`],
  ['config/subject.json', read('run/config/subject.json')],
];

const makeRoot = (files: ReadonlyArray<FileEntry>): string => {
  const root = mkdtempSync(join(tmpdir(), 'main-adapters-'));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

interface Outcome {
  readonly code: number;
  readonly urls: ReadonlyArray<string>;
  readonly lines: ReadonlyArray<string>;
}

/** A dry run of `program` at DAY_1 with `adapters` (absent when undefined). */
const dryRun = (adapters: ReadonlyArray<AdapterType> | undefined): Effect.Effect<Outcome> => {
  const root = makeRoot(configFiles());
  // Every address answers, the rendered one included, so a wrong fetch shows as a request.
  const fetcher = testFetcher(
    new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(read('run/feeds/news.xml.txt'))],
      [CLUB_URL, fetched(read('page/club-events.html.txt'))],
      [PERMITS_URL, fetched(read('rendered/permit-list.html.txt'))],
    ]),
  );
  const sink = collectingSink();
  const options: MainOptions =
    adapters === undefined ? { root, dryRun: true } : { root, dryRun: true, adapters };
  const test = Effect.gen(function* () {
    yield* TestClock.setTime(DAY_1);
    const code = yield* Effect.provide(program(options), Layer.mergeAll(fetcher.layer, sink.layer));
    return { code, urls: fetcher.requests.map((r) => r.url), lines: sink.lines };
  });
  return test.pipe(
    Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
  );
};

const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<unknown> =>
  linesOf(lines, 'source_failed').map((line) => line['source']);

describe('program runs the adapters it is given (criterion 4)', () => {
  it.effect('absent: the feed and the page are read, the rendered source is not', () => {
    return Effect.gen(function* () {
      const outcome = yield* dryRun(undefined);
      expect(outcome.code).toBe(0);
      expect(outcome.urls).toEqual([NEWS_URL, CLUB_URL]);
      expect(failuresOf(outcome.lines)).toEqual([]);
      expect(outcome.lines.filter((line) => line.includes('src-permits'))).toEqual([]);
      for (const line of outcome.lines) expect(allowListViolation(line), line).toBeNull();
    });
  });

  it.effect('page: only the page source is read', () => {
    return Effect.gen(function* () {
      const outcome = yield* dryRun(['page']);
      expect(outcome.code).toBe(0);
      expect(outcome.urls).toEqual([CLUB_URL]);
      expect(failuresOf(outcome.lines)).toEqual([]);
    });
  });

  it.effect('feed and page: both are read, the rendered source is not', () => {
    return Effect.gen(function* () {
      const outcome = yield* dryRun(['feed', 'page']);
      expect(outcome.code).toBe(0);
      expect(outcome.urls).toEqual([NEWS_URL, CLUB_URL]);
      expect(failuresOf(outcome.lines)).toEqual([]);
    });
  });

  it.effect('rendered-page: the fetcher is asked nothing', () => {
    return Effect.gen(function* () {
      const outcome = yield* dryRun(['rendered-page']);
      expect(outcome.code).toBe(0);
      expect(outcome.urls).toEqual([]);
      for (const line of outcome.lines) expect(allowListViolation(line), line).toBeNull();
      // Only the rendered source may be named; whether it fails here depends on part B.
      const named = failuresOf(outcome.lines).filter((source) => source !== 'src-permits');
      expect(named).toEqual([]);
    });
  });
});
