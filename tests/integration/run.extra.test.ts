// The collection run, beyond tests/integration/run.test.ts: docs/decisions/0006, "The run" and
// "Details settled with the tests". Markers of a source that is retired but still configured are
// kept; a defect inside one source is that source's `internal` failure and carries nothing
// further; a defect anywhere else is a RunFailure `internal`; an answer without validators
// leaves the source without markers; the outputs are read before any request; the machine's
// time zone does not reach any file. Every name, place and host is invented.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { run, type RunFailure, type RunSummary } from '../../src/pipeline/run.js';
import { Fetcher } from '../../src/services/fetcher.js';
import { Store } from '../../src/services/store.js';
import { isRecord, renderingsOf } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  linesOf,
  memoryStore,
  NOT_MODIFIED,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/run/${name}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// 2026-03-14T20:00:00Z: both fixture sources are due; `today` is 2026-03-15 in Etc/GMT-10.
const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);

const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const BULLETIN_URL = 'https://bulletin.saltmarsh.example/atom.xml';
const NEWS_ETAG = '"ledger-5102"';
const BULLETIN_MODIFIED = 'Sat, 14 Mar 2026 12:00:00 GMT';

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';
const README = 'README.md';
const DIGEST = 'digest/2026-03-15.md';

const NEWS_BODY = fixture('feeds/news.xml.txt');
const BULLETIN_BODY = fixture('feeds/bulletin.xml.txt');

type FileEntry = readonly [path: string, text: string];

const EXPECTED: ReadonlyArray<FileEntry> = [
  [EVIDENCE, fixture('expected/evidence.json.txt')],
  [HEALTH, fixture('expected/health.json.txt')],
  [MARKERS, fixture('expected/markers.json.txt')],
  [DIGEST, fixture('expected/digest-2026-03-15.md.txt')],
  [README, fixture('expected/README.md.txt')],
];

const configFiles = (): Array<FileEntry> => [
  [SOURCES, fixture('config/sources.json')],
  [SUBJECT, fixture('config/subject.json')],
];

const afterDay1 = (): Array<FileEntry> => [...configFiles(), ...EXPECTED];

const standardAnswers = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([
    [NEWS_URL, fetched(NEWS_BODY, NEWS_ETAG, null)],
    [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
  ]);

/** Planted text that stands for fetched or configured text: it must reach no log line or error. */
const PLANTED = 'wrenfold-planted-text';

const expectSafe = (lines: ReadonlyArray<string>, failure?: RunFailure): void => {
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    expect(line.includes(PLANTED), line).toBe(false);
  }
  if (failure !== undefined) {
    expect(renderingsOf(failure).some((text) => text.includes(PLANTED))).toBe(false);
  }
};

const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  linesOf(lines, 'source_failed').map((line) =>
    [line['source'], line['adapter'], line['error_class']].map(String).join(' '),
  );

const configWith = (change: (sources: Array<Record<string, unknown>>) => void): string => {
  const config: unknown = JSON.parse(fixture('config/sources.json'));
  if (!isRecord(config) || !Array.isArray(config['sources'])) throw new Error('bad fixture');
  const sources = config['sources'].filter(isRecord);
  change(sources);
  return canonicalText({ ...config, sources });
};

const withFile = (files: ReadonlyArray<FileEntry>, path: string, text: string): FileEntry[] => [
  ...files.filter(([name]) => name !== path),
  [path, text],
];

describe('markers of a source that is configured but retired are kept', () => {
  it.effect('the retired source is not fetched; its markers stay and its health goes', () => {
    const config = configWith((sources) => {
      const bulletin = sources.find((source) => source['id'] === 'src-bulletin');
      if (bulletin !== undefined) bulletin['status'] = 'retired';
    });
    const store = memoryStore(withFile(afterDay1(), SOURCES, config));
    const fetcher = testFetcher(standardAnswers());
    const sink = collectingSink();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      const summary = yield* Effect.provide(
        run,
        Layer.mergeAll(fetcher.layer, store.layer, sink.layer),
      );
      expect(summary.sources).toBe(1);
      expect(fetcher.requests.map((request) => request.url)).toEqual([NEWS_URL]);
      expect(store.files.get(MARKERS)).toBe(fixture('expected/markers.json.txt'));
      expect(store.writes.map((write) => write.path)).not.toContain(MARKERS);
      expect(store.files.get(HEALTH)).toBe(
        canonicalText({
          sources: [{ since: '2026-03-15', source: 'src-news', state: 'ok' }],
          version: 1,
        }),
      );
    });
  });
});

describe('a defect inside one source is that source failing with internal', () => {
  const dyingFetcher = (how: 'die' | 'throw') =>
    Layer.succeed(Fetcher, {
      fetch: (request) => {
        if (request.url !== NEWS_URL) return Effect.succeed(fetched(BULLETIN_BODY, null, null));
        if (how === 'throw') throw new Error(`fetcher broke on ${PLANTED}`);
        return Effect.die(new Error(`fetcher broke on ${PLANTED}`));
      },
    });

  for (const how of ['die', 'throw'] as const) {
    it.effect(`a fetcher that ${how}s: the run goes on and nothing of the defect is kept`, () => {
      const store = memoryStore(configFiles());
      const sink = collectingSink();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DAY_1);
        const summary: RunSummary = yield* Effect.provide(
          run,
          Layer.mergeAll(dyingFetcher(how), store.layer, sink.layer),
        );
        expect(summary).toEqual({ sources: 2, failed: 1, items: 1, matched: 0, stored: 0 });
        expect(failuresOf(sink.lines)).toEqual(['src-news feed internal']);
        expect(store.files.get(HEALTH)).toBe(
          canonicalText({
            sources: [
              { since: '2026-03-15', source: 'src-bulletin', state: 'ok' },
              { since: '2026-03-15', source: 'src-news', state: 'failing' },
            ],
            version: 1,
          }),
        );
        expectSafe(sink.lines);
        for (const text of store.files.values()) expect(text.includes(PLANTED)).toBe(false);
      });
    });
  }

  it.effect('a body that is not a string is internal for that source only', () => {
    const fetcher = Layer.succeed(Fetcher, {
      fetch: (request) =>
        request.url === NEWS_URL
          ? Effect.succeed({
              _tag: 'Fetched' as const,
              body: Symbol(PLANTED) as unknown as string,
              etag: null,
              lastModified: null,
            })
          : Effect.succeed(fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)),
    });
    const store = memoryStore(configFiles());
    const sink = collectingSink();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      const summary = yield* Effect.provide(run, Layer.mergeAll(fetcher, store.layer, sink.layer));
      expect(summary.failed).toBe(1);
      expect(failuresOf(sink.lines)).toEqual(['src-news feed internal']);
      expectSafe(sink.lines);
    });
  });
});

describe('a defect outside the sources is a RunFailure internal', () => {
  const storeThat = (dies: 'read' | 'write') => {
    const inner = memoryStore(configFiles());
    const layer = Layer.succeed(Store, {
      read: (path) =>
        dies === 'read' && path === EVIDENCE
          ? Effect.die(new Error(`store broke on ${PLANTED}`))
          : Effect.succeed(inner.files.get(path) ?? null),
      write: (path) =>
        dies === 'write'
          ? Effect.die(new Error(`store broke on ${PLANTED} at ${path}`))
          : Effect.void,
    });
    return layer;
  };

  for (const dies of ['read', 'write'] as const) {
    it.effect(`a store whose ${dies} dies: internal, with nothing of the defect`, () => {
      const fetcher = testFetcher(standardAnswers());
      const sink = collectingSink();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DAY_1);
        const failure = yield* Effect.flip(
          Effect.provide(run, Layer.mergeAll(fetcher.layer, storeThat(dies), sink.layer)),
        );
        expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'internal' });
        if (dies === 'read') expect(fetcher.requests).toEqual([]);
        expectSafe(sink.lines, failure);
      });
    });
  }
});

describe('markers follow the answer', () => {
  it.effect('an answer without validators removes the stored markers of that source', () => {
    const answers = standardAnswers();
    answers.set(NEWS_URL, fetched(NEWS_BODY, null, null));
    const store = memoryStore(afterDay1());
    const fetcher = testFetcher(answers);
    const sink = collectingSink();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      yield* Effect.provide(run, Layer.mergeAll(fetcher.layer, store.layer, sink.layer));
      expect(fetcher.requests[0]).toEqual({ url: NEWS_URL, etag: NEWS_ETAG, lastModified: null });
      expect(store.files.get(MARKERS)).toBe(
        canonicalText({
          latest_digest: '2026-03-15',
          sources: [{ etag: null, last_modified: BULLETIN_MODIFIED, source: 'src-bulletin' }],
          version: 1,
        }),
      );
    });
  });
});

describe('everything is read before any request', () => {
  for (const path of [SOURCES, SUBJECT, README, DIGEST]) {
    it.effect(`a store that cannot read ${path}: storage, no request, no write`, () => {
      const store = memoryStore(afterDay1());
      store.failReads.add(path);
      const fetcher = testFetcher(standardAnswers());
      const sink = collectingSink();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DAY_1);
        const failure = yield* Effect.flip(
          Effect.provide(run, Layer.mergeAll(fetcher.layer, store.layer, sink.layer)),
        );
        expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
        expect(fetcher.requests).toEqual([]);
        expect(store.writes).toEqual([]);
        expect(sink.lines).toEqual(['{"event":"run_started"}']);
      });
    });
  }
});

describe('a json-api source', () => {
  it.effect('is not requested until its adapter exists', () => {
    const office = 'https://office.harborvale.example/api/posts';
    const config = configWith((sources) => {
      sources.push({
        id: 'src-office',
        status: 'active',
        adapter: 'json-api',
        url: office,
        cadence_minutes: 30,
        authority: 'official_office',
        role_titles_apply: true,
      });
    });
    const answers = standardAnswers();
    answers.set(office, fetched('{"posts":[]}', null, null));
    const store = memoryStore(withFile(configFiles(), SOURCES, config));
    const fetcher = testFetcher(answers);
    const sink = collectingSink();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      yield* Effect.provide(run, Layer.mergeAll(fetcher.layer, store.layer, sink.layer));
      expect(fetcher.requests.map((request) => request.url)).toEqual([NEWS_URL, BULLETIN_URL]);
    });
  });
});

describe("the machine's time zone reaches no output (C13)", () => {
  it.effect('a run under another TZ writes the same five files', () => {
    const previous = process.env['TZ'];
    const restore = Effect.sync(() => {
      if (previous === undefined) delete process.env['TZ'];
      else process.env['TZ'] = previous;
    });
    const store = memoryStore(configFiles());
    const fetcher = testFetcher(standardAnswers());
    const sink = collectingSink();
    const program = Effect.gen(function* () {
      process.env['TZ'] = 'Etc/GMT+11';
      yield* TestClock.setTime(DAY_1);
      yield* Effect.provide(run, Layer.mergeAll(fetcher.layer, store.layer, sink.layer));
      for (const [path, text] of EXPECTED) expect(store.files.get(path), path).toBe(text);
    });
    return program.pipe(Effect.ensuring(restore));
  });
});

describe('the write order: evidence, health, markers, digest, README.md', () => {
  it.effect('a first run writes the five files in exactly that order', () => {
    const store = memoryStore(configFiles());
    const fetcher = testFetcher(standardAnswers());
    const sink = collectingSink();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      yield* Effect.provide(run, Layer.mergeAll(fetcher.layer, store.layer, sink.layer));
      expect(store.writes.map((write) => write.path)).toEqual([
        EVIDENCE,
        HEALTH,
        MARKERS,
        DIGEST,
        README,
      ]);
    });
  });

  it.effect('a failed evidence write never leaves markers that hide the items next time', () => {
    // A source that honours its validators: "not modified" when the request carries the one
    // it handed out, the whole feed otherwise.
    const requests: Array<{ readonly url: string; readonly conditional: boolean }> = [];
    const fetcher = Layer.succeed(Fetcher, {
      fetch: (request) =>
        Effect.sync(() => {
          if (request.url === NEWS_URL) {
            const conditional = request.etag === NEWS_ETAG;
            requests.push({ url: request.url, conditional });
            return conditional ? NOT_MODIFIED : fetched(NEWS_BODY, NEWS_ETAG, null);
          }
          const conditional = request.lastModified === BULLETIN_MODIFIED;
          requests.push({ url: request.url, conditional });
          return conditional ? NOT_MODIFIED : fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED);
        }),
    });
    const store = memoryStore(configFiles());
    store.failWrites.add(EVIDENCE);
    const sink = collectingSink();
    const layer = Layer.mergeAll(fetcher, store.layer, sink.layer);
    return Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      const failure = yield* Effect.flip(Effect.provide(run, layer));
      expect(failure.errorClass).toBe('storage');

      store.failWrites.clear();
      yield* Effect.provide(run, layer);
      expect(store.files.get(EVIDENCE)).toBe(fixture('expected/evidence.json.txt'));
      expect(requests.slice(2)).toEqual([
        { url: NEWS_URL, conditional: false },
        { url: BULLETIN_URL, conditional: false },
      ]);
    });
  });
});
