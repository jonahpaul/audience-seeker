// Extra cases for docs/decisions/0013, part A, not covered by run.rendered.test.ts or
// run.selection.test.ts:
// - "Settled while the tests were written": runWith({ adapters: [] }) reads nothing. An empty
//   selection is not the default selection.
// - A renderer that fails with a class outside the RenderFailure list is that source failing
//   with `internal`, and nothing it carries reaches the log (as for a fetch failure, C16).
// - "The run's own limits (added after review)": a finished page longer than 2,000,000
//   characters is `too_large` and not parsed; a render that has not answered after 60 seconds
//   on the Clock is `timeout`, its fibre interrupted, and the run goes on to the next source.
// - "Reading": an ok render drops validators stored earlier for the source.
//
// Clock as in run.rendered.test.ts: DAY_1 is 2026-03-14T20:00:00Z (2026-03-15 in Etc/GMT-10);
// DAY_2 is one day later, a later slot for every source. Every name, place and host is
// invented; hosts are under .example.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Fiber, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import type { AdapterType } from '../../src/domain/config.js';
import { runWith } from '../../src/pipeline/run.js';
import { Renderer, type RenderFailure } from '../../src/services/renderer.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  linesOf,
  memoryStore,
  testFetcher,
  testRenderer,
  type FetchAnswer,
  type RenderAnswer,
} from '../support/run-layers.js';

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;

const PERMITS_URL = 'https://permits.harborvale.example/list';
const CLUB_URL = 'https://club.varrowick.example/events/';
const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';

const RENDERED = {
  id: 'src-permits',
  status: 'active',
  adapter: 'rendered-page',
  url: PERMITS_URL,
  cadence_minutes: 360,
  authority: 'permit',
  role_titles_apply: true,
  page: { container: 'table.list', item: 'tr.entry', title: 'td.title', link: 'a' },
  render: { wait_for: 'table.list tr.entry' },
};

const CLUB = {
  id: 'src-club',
  status: 'active',
  adapter: 'page',
  url: CLUB_URL,
  cadence_minutes: 30,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  page: { container: 'main .event-list', item: 'article.event', title: 'h3', link: 'a.more' },
};

const NEWS = {
  id: 'src-news',
  status: 'active',
  adapter: 'feed',
  url: NEWS_URL,
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

const PERMITS_BODY = read('rendered/permit-list.html.txt');

function setup(sources: ReadonlyArray<unknown> = [NEWS, CLUB, RENDERED]) {
  const fetcher = testFetcher(
    new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(read('run/feeds/news.xml.txt'))],
      [CLUB_URL, fetched(read('page/club-events.html.txt'))],
      [PERMITS_URL, fetched(read('rendered/permit-list.html.txt'))],
    ]),
  );
  const renderer = testRenderer(new Map<string, RenderAnswer>([[PERMITS_URL, PERMITS_BODY]]));
  const store = memoryStore([
    ['config/sources.json', canonicalText({ tick_minutes: 30, time_zone: 'Etc/GMT-10', sources })],
    ['config/subject.json', read('run/config/subject.json')],
  ]);
  const sink = collectingSink();
  const base = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
  const layer = Layer.mergeAll(base, Layer.succeed(Renderer, { render: renderer.render }));
  return { fetcher, renderer, store, sink, base, layer };
}
type Env = ReturnType<typeof setup>;

const runAt = (env: Env, at: number, adapters: ReadonlyArray<AdapterType> | null) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(runWith({ adapters }), env.layer);
  });

const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  linesOf(lines, 'source_failed').map((line) =>
    [line['source'], line['adapter'], line['error_class']].map(textOf).join(' '),
  );

describe('runWith({ adapters: [] }) reads nothing (0013, "Settled while the tests were written")', () => {
  it.effect('no request, no render, no failure, and every file as it was', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1, ['json-api', 'feed', 'page', 'rendered-page']);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      const fetches = env.fetcher.requests.length;
      const renders = env.renderer.requests.length;
      const linesBefore = env.sink.lines.length;

      // DAY_2 is a later slot: every source would be due if it were selected.
      const summary = yield* runAt(env, DAY_2, []);
      expect(summary).toEqual({ sources: 0, failed: 0, items: 0, matched: 0, stored: 0 });
      expect(env.fetcher.requests).toHaveLength(fetches);
      expect(env.renderer.requests).toHaveLength(renders);
      const lines = env.sink.lines.slice(linesBefore);
      expect(failuresOf(lines)).toEqual([]);
      for (const source of ['src-news', 'src-club', 'src-permits']) {
        expect(lines.filter((line) => line.includes(source))).toEqual([]);
      }
      // Only the digest of the new day and the dashboard may change: no state file does.
      for (const path of ['state/evidence.json', 'state/health.json', 'state/markers.json']) {
        expect(env.store.files.get(path), path).toBe(files.get(path));
      }
      const written = env.store.writes.slice(writes).map((write) => write.path);
      expect(written.filter((path) => path.startsWith('state/'))).toEqual([]);
    });
  });
});

describe('a renderer failure outside the RenderFailure list (C16)', () => {
  it.effect('is that source failing with internal, with nothing it carries in the log', () => {
    const planted = 'PLANTEDrenderclass at https://permits.harborvale.example/list';
    const env = setup();
    // A renderer breaking its contract: a class that is not a render class, and an extra field.
    const odd = { _tag: 'RenderFailure', errorClass: planted, detail: planted };
    const bad = Layer.succeed(Renderer, {
      render: () => Effect.fail(odd as unknown as RenderFailure),
    });
    return Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      const program = runWith({ adapters: ['page', 'rendered-page'] });
      const summary = yield* Effect.provide(program, Layer.mergeAll(env.base, bad));
      expect(summary.sources).toBe(2);
      expect(summary.failed).toBe(1);
      expect(failuresOf(env.sink.lines)).toEqual(['src-permits rendered-page internal']);
      for (const line of env.sink.lines) expect(allowListViolation(line), line).toBeNull();
      const log = env.sink.lines.join('\n');
      expect(log.includes('PLANTED')).toBe(false);
      expect(log.includes('harborvale')).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------------------
// The run's own limits (0013, part A, "The run's own limits").
// ---------------------------------------------------------------------------------------

const SIZE_LIMIT = 2_000_000;

/** The fixture page with an HTML comment at its end, so that it is exactly `length` long. */
const pageOfLength = (length: number): string => {
  const filler = length - PERMITS_BODY.length - '<!---->'.length;
  if (filler < 0) throw new Error('the fixture page is longer than the length asked for');
  const page = `${PERMITS_BODY}<!--${'x'.repeat(filler)}-->`;
  if (page.length !== length) throw new Error('the padded page has the wrong length');
  return page;
};

const markersEntryOf = (env: Env, source: string): unknown => {
  const text = env.store.files.get('state/markers.json');
  if (text === undefined) return undefined;
  const value: unknown = JSON.parse(text);
  const list: unknown =
    typeof value === 'object' && value !== null ? Reflect.get(value, 'sources') : [];
  return Array.isArray(list)
    ? list.find(
        (entry: unknown) =>
          typeof entry === 'object' && entry !== null && Reflect.get(entry, 'source') === source,
      )
    : undefined;
};

const evidenceOf = (env: Env, source: string): ReadonlyArray<unknown> => {
  const text = env.store.files.get('state/evidence.json');
  if (text === undefined) return [];
  const value: unknown = JSON.parse(text);
  const list: unknown =
    typeof value === 'object' && value !== null ? Reflect.get(value, 'evidence') : [];
  return Array.isArray(list)
    ? list.filter(
        (record: unknown) =>
          typeof record === 'object' && record !== null && Reflect.get(record, 'source') === source,
      )
    : [];
};

describe('the size limit: a finished page over 2,000,000 characters', () => {
  it.effect('one character over is too_large, nothing stored for it, evidence kept', () => {
    const env = setup([RENDERED, CLUB]);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1, ['page', 'rendered-page']);
      const evidence = env.store.files.get('state/evidence.json');
      const entry = markersEntryOf(env, 'src-permits');
      expect(evidenceOf(env, 'src-permits')).toHaveLength(2);
      const linesBefore = env.sink.lines.length;
      env.renderer.answers.set(PERMITS_URL, pageOfLength(SIZE_LIMIT + 1));
      const summary = yield* runAt(env, DAY_2, ['page', 'rendered-page']);
      expect(summary).toEqual({ sources: 2, failed: 1, items: 3, matched: 2, stored: 0 });
      expect(failuresOf(env.sink.lines.slice(linesBefore))).toEqual([
        'src-permits rendered-page too_large',
      ]);
      expect(env.store.files.get('state/evidence.json')).toBe(evidence);
      expect(markersEntryOf(env, 'src-permits')).toEqual(entry);
    });
  });

  it.effect(
    'one character over on a first run: too_large, even though the page would parse',
    () => {
      const env = setup([RENDERED]);
      env.renderer.answers.set(PERMITS_URL, pageOfLength(SIZE_LIMIT + 1));
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1, ['rendered-page']);
        expect(summary).toEqual({ sources: 1, failed: 1, items: 0, matched: 0, stored: 0 });
        expect(failuresOf(env.sink.lines)).toEqual(['src-permits rendered-page too_large']);
        expect(evidenceOf(env, 'src-permits')).toEqual([]);
        expect(markersEntryOf(env, 'src-permits')).toBeUndefined();
      });
    },
  );

  it.effect('exactly 2,000,000 characters is read as any other page', () => {
    const env = setup([RENDERED]);
    env.renderer.answers.set(PERMITS_URL, pageOfLength(SIZE_LIMIT));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1, ['rendered-page']);
      expect(summary).toEqual({ sources: 1, failed: 0, items: 3, matched: 2, stored: 2 });
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expect(evidenceOf(env, 'src-permits')).toHaveLength(2);
    });
  });
});

describe('the time limit: a render that has not answered after 60 seconds on the Clock', () => {
  /** Yields until the renderer has been asked `count` times in all, then once more. */
  const untilRendered = (requests: ReadonlyArray<unknown>, count: number) =>
    Effect.gen(function* () {
      for (let turn = 0; turn < 1000 && requests.length < count; turn++) yield* Effect.yieldNow;
      expect(requests).toHaveLength(count);
      yield* Effect.yieldNow;
    });

  it.effect('is timeout, its fibre interrupted, the next source read, evidence kept', () => {
    const env = setup([RENDERED, CLUB]);
    const state = { interrupted: false };
    const requests: Array<unknown> = [];
    const hanging = Layer.succeed(Renderer, {
      render: (request) =>
        Effect.suspend(() => {
          requests.push(request);
          return Effect.never;
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              state.interrupted = true;
            }),
          ),
        ),
    });
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1, ['page', 'rendered-page']);
      const evidence = env.store.files.get('state/evidence.json');
      const entry = markersEntryOf(env, 'src-permits');
      expect(evidenceOf(env, 'src-permits')).toHaveLength(2);
      const fetchesBefore = env.fetcher.requests.length;
      const linesBefore = env.sink.lines.length;

      yield* TestClock.setTime(DAY_2);
      const program = runWith({ adapters: ['page', 'rendered-page'] });
      const fiber = yield* Effect.provide(program, Layer.mergeAll(env.base, hanging)).pipe(
        Effect.forkChild,
      );
      yield* untilRendered(requests, 1);
      expect(state.interrupted).toBe(false);
      // The club source comes after the rendered one: not read while the render hangs.
      expect(env.fetcher.requests).toHaveLength(fetchesBefore);
      yield* TestClock.adjust(60_000);
      const summary = yield* Fiber.join(fiber);

      expect(state.interrupted).toBe(true);
      expect(summary).toEqual({ sources: 2, failed: 1, items: 3, matched: 2, stored: 0 });
      expect(failuresOf(env.sink.lines.slice(linesBefore))).toEqual([
        'src-permits rendered-page timeout',
      ]);
      expect(env.fetcher.requests.slice(fetchesBefore).map((r) => r.url)).toEqual([CLUB_URL]);
      expect(env.store.files.get('state/evidence.json')).toBe(evidence);
      expect(markersEntryOf(env, 'src-permits')).toEqual(entry);
      for (const line of env.sink.lines) expect(allowListViolation(line), line).toBeNull();
    });
  });

  it.effect('an answer at 59.999 seconds is used', () => {
    const env = setup([RENDERED, CLUB]);
    const requests: Array<unknown> = [];
    const slow = Layer.succeed(Renderer, {
      render: (request) =>
        Effect.suspend(() => {
          requests.push(request);
          return Effect.sleep(59_999).pipe(Effect.as(PERMITS_BODY));
        }),
    });
    return Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      const program = runWith({ adapters: ['page', 'rendered-page'] });
      const fiber = yield* Effect.provide(program, Layer.mergeAll(env.base, slow)).pipe(
        Effect.forkChild,
      );
      yield* untilRendered(requests, 1);
      yield* TestClock.adjust(59_999);
      const summary = yield* Fiber.join(fiber);
      expect(summary).toEqual({ sources: 2, failed: 0, items: 6, matched: 4, stored: 4 });
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expect(evidenceOf(env, 'src-permits')).toHaveLength(2);
      expect(markersEntryOf(env, 'src-permits')).toEqual({
        checked: '2026-03-14T20:00:00.000Z',
        etag: null,
        last_modified: null,
        source: 'src-permits',
      });
    });
  });
});

// ---------------------------------------------------------------------------------------
// Validators (0013, part A, "Reading").
// ---------------------------------------------------------------------------------------

describe('an ok render drops validators stored earlier', () => {
  it.effect('etag and last_modified become null, checked moves to the tick start', () => {
    const env = setup([RENDERED]);
    // An entry left from an earlier slot, for example from when the source was a page source.
    env.store.files.set(
      'state/markers.json',
      canonicalText({
        latest_digest: null,
        sources: [
          {
            checked: '2026-03-14T12:00:00.000Z',
            etag: '"permits-v7"',
            last_modified: 'Fri, 13 Mar 2026 09:30:00 GMT',
            source: 'src-permits',
          },
        ],
        version: 2,
      }),
    );
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1 + 17 * 60_000, ['rendered-page']);
      expect(summary).toEqual({ sources: 1, failed: 0, items: 3, matched: 2, stored: 2 });
      expect(env.renderer.requests).toHaveLength(1);
      expect(env.fetcher.requests).toEqual([]);
      expect(markersEntryOf(env, 'src-permits')).toEqual({
        checked: '2026-03-14T20:00:00.000Z',
        etag: null,
        last_modified: null,
        source: 'src-permits',
      });
    });
  });
});
