// Criteria 3, 4 and 6 of docs/decisions/0014 (C03, C16, C18), and the run side of criterion 5:
// the extra terms of a permit source in the collection run. On a source with `also_match`, an
// entry that mentions only a term is stored with `match: "keyword"`; the same entry from a source
// without the terms is discarded unsaved; an entry that mentions neither is discarded; an entry
// that names the subject is still a `name` record. The evidence file round-trips a `keyword`
// record, a later run keeps it, and a file written before this change still decodes. No term
// reaches a log line, and a configured term is written nowhere but in the configuration.
//
// Each run case is run twice: for a `page` source (fetched) and for a `rendered-page` source (the
// test renderer of tests/support/run-layers.ts), so the terms are shown to reach both paths. Both
// read the same board, tests/fixtures/keywords/permit-board.html.txt, with five entries:
//   P-0311  names the subject                         -> name
//   P-0312  'lantern parade' only                     -> keyword (the term is written
//                                                        '  Lantern<ZWSP>  PARADE ' in the file)
//   P-0313  neither                                   -> discarded
//   P-0314  'HARBOUR FÊTE' only                       -> keyword (term 'Harbour Fête')
//   P-0315  names the subject and a term, no link     -> name
// The third term, 'saltmarsh regatta', is on no entry.
//
// Clock as in run.page.test.ts: DAY_1 is 2026-03-14T20:00:00Z, which is 2026-03-15 06:00 in the
// configured zone Etc/GMT-10; DAY_2 is one day later. Every name, term, place and host is
// invented; hosts are under .example.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Exit, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { encodeEvidenceFile, type Evidence } from '../../src/domain/records.js';
import { run, runWith } from '../../src/pipeline/run.js';
import { Renderer } from '../../src/services/renderer.js';
import { asSourceId, isRecord } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  memoryStore,
  testFetcher,
  testRenderer,
  type FetchAnswer,
  type RenderAnswer,
} from '../support/run-layers.js';
import {
  decodeEvidenceFailure,
  decodeEvidenceSuccess,
  EVIDENCE_KEYS,
  EVIDENCE_PATH,
  expectWellFormedStateError,
  plainIssues,
} from '../support/state-checks.js';

interface RunSummaryShape {
  readonly sources: number;
  readonly failed: number;
  readonly items: number;
  readonly matched: number;
  readonly stored: number;
}

type Variant = 'page' | 'rendered-page';
type JsonObject = Record<string, unknown>;

const VARIANTS: ReadonlyArray<Variant> = ['page', 'rendered-page'];

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** 'ev-' and the first 24 hex characters of SHA-256 over the source id, a line feed and the key. */
const evidenceIdOf = (source: string, key: string): string =>
  `ev-${sha256(`${source}\n${key}`).slice(0, 24)}`;

/** The match value this note adds, typed so the file reads the same before and after it. */
const KEYWORD_MATCH = 'keyword' as string as Evidence['match'];

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const README = 'README.md';
const DIGEST_1 = 'digest/2026-03-15.md';

const BOARD_URL = 'https://permits.brackenmoor.example/board/';
const NOTICES_URL = 'https://notices.brackenmoor.example/board/';
const BODY = read('keywords/permit-board.html.txt');

const P0311 = 'https://permits.brackenmoor.example/board/p-0311';
const P0312 = 'https://permits.brackenmoor.example/board/p-0312';
const P0314 = 'https://permits.brackenmoor.example/board/p-0314';

const MAPPING = { container: 'table.board', item: 'tr.entry', title: 'td.title', link: 'a' };
const WAIT_FOR = 'table.board tr.entry';

/** The terms as written in the configuration; the first cleans to 'Lantern PARADE'. */
const RAW_TERMS: ReadonlyArray<string> = [
  '  Lantern\u{200B}  PARADE ',
  'Harbour F\u{EA}te',
  'saltmarsh regatta',
];

/** A permit source of the variant's adapter, with `terms` as its also_match or without one. */
const sourceOf = (
  variant: Variant,
  id: string,
  url: string,
  terms: ReadonlyArray<string> | null,
): JsonObject => ({
  id,
  status: 'active',
  adapter: variant,
  url,
  cadence_minutes: variant === 'page' ? 30 : 360,
  authority: 'permit',
  role_titles_apply: false,
  page: MAPPING,
  ...(variant === 'rendered-page' ? { render: { wait_for: WAIT_FOR } } : {}),
  ...(terms === null ? {} : { also_match: terms }),
});

const configText = (sources: ReadonlyArray<unknown>): string =>
  canonicalText({ tick_minutes: 30, time_zone: 'Etc/GMT-10', sources });

/** The board with a text replacement that must take place. */
const replaced = (body: string, from: string, to: string): string => {
  if (!body.includes(from)) throw new Error('the replacement does not apply to the fixture');
  return body.replace(from, to);
};

// ---------------------------------------------------------------------------------------
// Harness.
// ---------------------------------------------------------------------------------------

/**
 * A store holding the configuration of `sources`, the fixture subject (the one name 'Mara
 * Quill', no role titles) and any `initial` files; a fetcher and a renderer that both answer the
 * two board addresses with the board.
 */
function setup(
  variant: Variant,
  sources: ReadonlyArray<unknown>,
  initial: ReadonlyArray<readonly [string, string]> = [],
) {
  const fetcher = testFetcher(
    new Map<string, FetchAnswer>([
      [BOARD_URL, fetched(BODY)],
      [NOTICES_URL, fetched(BODY)],
    ]),
  );
  const renderer = testRenderer(
    new Map<string, RenderAnswer>([
      [BOARD_URL, BODY],
      [NOTICES_URL, BODY],
    ]),
  );
  const store = memoryStore([
    [SOURCES, configText(sources)],
    [SUBJECT, read('run/config/subject.json')],
    ...initial,
  ]);
  const sink = collectingSink();
  const layer = Layer.mergeAll(
    fetcher.layer,
    store.layer,
    sink.layer,
    Layer.succeed(Renderer, { render: renderer.render }),
  );
  return { variant, fetcher, renderer, store, sink, layer };
}
type Env = ReturnType<typeof setup>;

/** A run at `at`: the plain run for a page source, the rendered-page run for a rendered one. */
const runAt = (env: Env, at: number): Effect.Effect<RunSummaryShape, unknown> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    const program = env.variant === 'page' ? run : runWith({ adapters: ['rendered-page'] });
    return yield* Effect.provide(program, env.layer);
  });

/** Gives both the fetcher and the renderer a new board for every address. */
const serve = (env: Env, body: string): void => {
  for (const url of [BOARD_URL, NOTICES_URL]) {
    env.fetcher.answers.set(url, fetched(body));
    env.renderer.answers.set(url, body);
  }
};

const summaryOf = (
  sources: number,
  failed: number,
  items: number,
  matched: number,
  stored: number,
): RunSummaryShape => ({ sources, failed, items, matched, stored });

const fileObject = (env: Env, path: string): JsonObject => {
  const text = env.store.files.get(path);
  if (text === undefined) return {};
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
};

/** The stored evidence records of one source, sorted by item key. */
const recordsOf = (env: Env, source: string): ReadonlyArray<JsonObject> => {
  const all = listOf(fileObject(env, EVIDENCE)['evidence']).filter(isRecord);
  const mine = all.filter((record) => record['source'] === source);
  return [...mine].sort((a, b) => textOf(a['item_key']).localeCompare(textOf(b['item_key'])));
};

const recordWithKey = (env: Env, source: string, key: string): JsonObject | undefined =>
  recordsOf(env, source).find((record) => record['item_key'] === key);

/** Each stored record of a source as 'match title', sorted. */
const matchesOf = (env: Env, source: string): ReadonlyArray<string> => {
  const labels = recordsOf(env, source).map((r) => `${textOf(r['match'])} ${textOf(r['title'])}`);
  return [...labels].sort();
};

/** Every text written to the store, configuration included, as one string. */
const allWrites = (env: Env): string => env.store.writes.map((write) => write.text).join('\n');

/** Every text written to the store other than the configuration. */
const writesOutsideConfig = (env: Env): string => {
  const kept = env.store.writes.filter((write) => !write.path.startsWith('config/'));
  return kept.map((write) => write.text).join('\n');
};

/** Text from the configuration and the board that must never reach a log line, lower case. */
const NEEDLES: ReadonlyArray<string> = [
  'lantern',
  'parade',
  'harbour',
  'f\u{EA}te',
  'fete',
  'saltmarsh',
  'regatta',
  'mara quill',
  'quill',
  'tidewell',
  'corrow',
  'slipway',
  'marquee',
  'brackenmoor',
  '.example',
  'p-031',
  'table.board',
  'sha256:',
];

const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of NEEDLES) expect(lower.includes(needle), `log: ${needle}`).toBe(false);
  }
};

const ROAD_RECORD = {
  authority: 'permit',
  first_seen: '2026-03-15',
  id: evidenceIdOf('src-board', P0312),
  item_key: P0312,
  match: 'keyword',
  published_at: null,
  source: 'src-board',
  title: 'Road closure for the lantern parade',
  url: P0312,
};

const MARQUEE_RECORD = {
  authority: 'permit',
  first_seen: '2026-03-15',
  id: evidenceIdOf('src-board', P0314),
  item_key: P0314,
  match: 'keyword',
  published_at: null,
  source: 'src-board',
  title: 'Marquee for the HARBOUR F\u{CA}TE',
  url: P0314,
};

const MARKET_RECORD = {
  authority: 'permit',
  first_seen: '2026-03-15',
  id: evidenceIdOf('src-board', P0311),
  item_key: P0311,
  match: 'name',
  published_at: null,
  source: 'src-board',
  title: 'Quay market stalls',
  url: P0311,
};

const STAGE_RECORD = {
  authority: 'permit',
  first_seen: '2026-03-15',
  match: 'name',
  published_at: null,
  source: 'src-board',
  title: 'Stage on the green',
  url: BOARD_URL,
};

/** The records of src-board after a run with the terms, sorted by item key. */
const WITH_TERMS = [MARKET_RECORD, ROAD_RECORD, MARQUEE_RECORD, STAGE_RECORD];

/** Text of the entry that mentions neither, which must be written nowhere. */
const NEITHER_TEXT: ReadonlyArray<string> = [
  'Bench repair',
  'slipway',
  'Corrow',
  'p-0313',
  'P-0313',
];

/** Text of the two entries that mention only a term. */
const TERM_ONLY_TEXT: ReadonlyArray<string> = [
  'Road closure',
  'lantern parade',
  'Tidewell',
  'p-0312',
  'P-0312',
  'Marquee',
  'HARBOUR F\u{CA}TE',
  'Two tents',
  'p-0314',
  'P-0314',
];

for (const variant of VARIANTS) {
  const WITH = sourceOf(variant, 'src-board', BOARD_URL, RAW_TERMS);
  const WITHOUT = sourceOf(variant, 'src-board', BOARD_URL, null);

  // -------------------------------------------------------------------------------------
  // Criterion 3: what is stored and what is discarded.
  // -------------------------------------------------------------------------------------

  describe(`criterion 3, ${variant} source: entries kept for a term`, () => {
    it.effect('an entry that mentions only a term is stored with match keyword', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        // Five entries; two name the subject and two mention only a term.
        expect(summary).toEqual(summaryOf(1, 0, 5, 4, 4));
        const records = recordsOf(env, 'src-board');
        // Sorted by item key: the four links, then 'sha256:'.
        expect(records).toMatchObject(WITH_TERMS);
        for (const record of records) {
          expect(Object.keys(record).sort()).toEqual(EVIDENCE_KEYS);
          expect(textOf(record['content_hash'])).toMatch(/^[0-9a-f]{64}$/);
          expect(Array.from(textOf(record['excerpt'])).length).toBeLessThanOrEqual(280);
        }
        const road = recordWithKey(env, 'src-board', P0312);
        expect(textOf(road?.['excerpt'])).toContain('Road closure for the lantern parade');
        const marquee = recordWithKey(env, 'src-board', P0314);
        expect(textOf(marquee?.['excerpt'])).toContain('HARBOUR F\u{CA}TE');
      });
    });

    it.effect('a term never raises the authority: the records stay permit leads (rule 5)', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const records = recordsOf(env, 'src-board');
        expect(records).toHaveLength(4);
        for (const record of records) expect(record['authority']).toBe('permit');
      });
    });

    it.effect('an entry that names the subject and mentions a term is a name record', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        expect(matchesOf(env, 'src-board')).toEqual([
          'keyword Marquee for the HARBOUR F\u{CA}TE',
          'keyword Road closure for the lantern parade',
          'name Quay market stalls',
          'name Stage on the green',
        ]);
      });
    });

    it.effect('an entry that mentions neither is written nowhere', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        expect(env.store.writes.length).toBeGreaterThan(0);
        const written = allWrites(env);
        for (const text of NEITHER_TEXT) expect(written.includes(text), text).toBe(false);
      });
    });
  });

  describe(`criterion 3, ${variant} source: without the terms nothing changes`, () => {
    it.effect('the same source without also_match discards the term-only entries unsaved', () => {
      const env = setup(variant, [WITHOUT]);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary).toEqual(summaryOf(1, 0, 5, 2, 2));
        expect(matchesOf(env, 'src-board')).toEqual([
          'name Quay market stalls',
          'name Stage on the green',
        ]);
        expect(env.store.writes.length).toBeGreaterThan(0);
        const written = allWrites(env);
        for (const text of [...TERM_ONLY_TEXT, ...NEITHER_TEXT]) {
          expect(written.includes(text), text).toBe(false);
        }
      });
    });

    it.effect('the terms of one source do not reach another source of the same run', () => {
      const other = sourceOf(variant, 'src-notices', NOTICES_URL, null);
      const env = setup(variant, [WITH, other]);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary).toEqual(summaryOf(2, 0, 10, 6, 6));
        expect(matchesOf(env, 'src-board')).toHaveLength(4);
        expect(matchesOf(env, 'src-notices')).toEqual([
          'name Quay market stalls',
          'name Stage on the green',
        ]);
      });
    });

    it.effect('the terms of one source do not reach another, whichever comes first', () => {
      const other = sourceOf(variant, 'src-notices', NOTICES_URL, null);
      const env = setup(variant, [other, WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        expect(matchesOf(env, 'src-board')).toHaveLength(4);
        expect(matchesOf(env, 'src-notices')).toEqual([
          'name Quay market stalls',
          'name Stage on the green',
        ]);
      });
    });
  });

  // -------------------------------------------------------------------------------------
  // Criterion 4: the evidence file keeps keyword records.
  // -------------------------------------------------------------------------------------

  describe(`criterion 4, ${variant} source: the evidence file`, () => {
    it.effect('the written file decodes and encodes back to the same bytes', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const text = env.store.files.get(EVIDENCE) ?? '';
        const decoded = decodeEvidenceSuccess(JSON.parse(text));
        const keywords = decoded.filter((record) => record.match === KEYWORD_MATCH);
        expect(keywords.map((record) => record.itemKey).sort()).toEqual([P0312, P0314]);
        expect(encodeEvidenceFile(decoded)).toBe(text);
      });
    });

    it.effect('the next run over the same board changes no evidence byte', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidence = env.store.files.get(EVIDENCE);
        expect(recordsOf(env, 'src-board')).toHaveLength(4);
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(1, 0, 5, 4, 0));
        expect(env.store.files.get(EVIDENCE)).toBe(evidence);
      });
    });

    it.effect('a later run without the terms keeps the keyword records as they were', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const before = recordsOf(env, 'src-board');
        expect(before).toHaveLength(4);
        env.store.files.set(SOURCES, configText([WITHOUT]));
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(1, 0, 5, 2, 0));
        expect(recordsOf(env, 'src-board')).toEqual(before);
      });
    });

    it.effect('a later run without the term-only entries on the board keeps their records', () => {
      const env = setup(variant, [WITH]);
      const start = BODY.indexOf('<tr class="entry">\n<td class="ref">P-0312');
      const end = BODY.indexOf('<tr class="entry">\n<td class="ref">P-0313');
      const shorter = replaced(BODY, BODY.slice(start, end), '');
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const road = recordWithKey(env, 'src-board', P0312);
        expect(road).toMatchObject(ROAD_RECORD);
        serve(env, shorter);
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(1, 0, 4, 3, 0));
        expect(recordWithKey(env, 'src-board', P0312)).toEqual(road);
      });
    });

    it.effect('a file written before this change is read and kept by a run with terms', () => {
      const old = read('state/evidence.two.json');
      const env = setup(variant, [WITH], [[EVIDENCE, old]]);
      return Effect.gen(function* () {
        const oldRecords = decodeEvidenceSuccess(JSON.parse(old));
        expect(oldRecords).toHaveLength(2);
        const summary = yield* runAt(env, DAY_1);
        expect(summary).toEqual(summaryOf(1, 0, 5, 4, 4));
        const all = decodeEvidenceSuccess(JSON.parse(env.store.files.get(EVIDENCE) ?? ''));
        expect(all).toHaveLength(6);
        for (const record of oldRecords) expect(all).toContainEqual(record);
        expect(recordsOf(env, 'src-board')).toMatchObject(WITH_TERMS);
      });
    });

    it.effect('an edited term-only entry changes its record and keeps first_seen', () => {
      const env = setup(variant, [WITH]);
      const edited = replaced(BODY, 'Lantern Guild.', 'Lantern Guild, two nights.');
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const before = recordWithKey(env, 'src-board', P0312);
        serve(env, edited);
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(1, 0, 5, 4, 1));
        const after = recordWithKey(env, 'src-board', P0312);
        expect(after).toMatchObject(ROAD_RECORD);
        expect(after?.['content_hash']).not.toBe(before?.['content_hash']);
        expect(textOf(after?.['excerpt'])).toContain('two nights');
      });
    });
  });

  // -------------------------------------------------------------------------------------
  // Criterion 6 and the terms' privacy: logs and written files.
  // -------------------------------------------------------------------------------------

  describe(`criterion 6, ${variant} source: no term in a log line`, () => {
    it.effect('the run log is the allow-listed lines only, with no term or entry text', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        yield* runAt(env, DAY_2);
        expectSafeLog(env.sink.lines);
      });
    });

    it.effect('a failing source with terms logs no term either', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        serve(env, '<html><body><p>lantern parade, Harbour F\u{EA}te</p></body></html>');
        const summary = yield* runAt(env, DAY_2);
        expect(summary.failed).toBe(1);
        expect(recordsOf(env, 'src-board')).toHaveLength(4);
        expectSafeLog(env.sink.lines);
      });
    });

    it.effect('terms on a non-lead source stop the run as config; no term is logged', () => {
      const news = { ...WITH, authority: 'major_news' };
      const env = setup(variant, [news]);
      return Effect.gen(function* () {
        const exit = yield* Effect.exit(runAt(env, DAY_1));
        expect(Exit.isFailure(exit)).toBe(true);
        expect(env.fetcher.requests).toEqual([]);
        expect(env.renderer.requests).toEqual([]);
        for (const line of env.sink.lines) {
          expect(allowListViolation(line), line).toBeNull();
          const lower = line.toLowerCase();
          for (const needle of [...NEEDLES, 'also_match']) {
            expect(lower.includes(needle), `log: ${needle}`).toBe(false);
          }
        }
      });
    });

    it.effect('a configured term is written nowhere outside the configuration', () => {
      const env = setup(variant, [WITH]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        yield* runAt(env, DAY_2);
        const written = writesOutsideConfig(env);
        expect(written.length).toBeGreaterThan(0);
        // On no entry: found nowhere, in any letter case.
        expect(written.toLowerCase().includes('saltmarsh')).toBe(false);
        expect(written.toLowerCase().includes('regatta')).toBe(false);
        // The configured form of the first term differs from the board's text: only page text
        // (titles and excerpts) may be stored, never the term itself.
        expect(written.includes('Lantern PARADE')).toBe(false);
        expect(written.includes('Lantern\u{200B}')).toBe(false);
        expect(written.includes('also_match')).toBe(false);
      });
    });
  });

  // -------------------------------------------------------------------------------------
  // Criterion 5 through the run: the dashboard and the digest it writes.
  // -------------------------------------------------------------------------------------

  describe(`criterion 5, ${variant} source: the files the run renders`, () => {
    it.effect('the dashboard and the day digest label the keyword records keyword', () => {
      const env = setup(variant, [WITH]);
      const line = (url: string): string =>
        `- **First seen 2026-03-15** · published unknown · permit · keyword · \` src-board \` · [source](${url})`;
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const readme = (env.store.files.get(README) ?? '').split('\n');
        const digest = (env.store.files.get(DIGEST_1) ?? '').split('\n');
        for (const lines of [readme, digest]) {
          expect(lines).toContain(line(P0312));
          expect(lines).toContain(line(P0314));
          expect(lines).toContain('  - Title: ` Road closure for the lantern parade `');
          const keywordLines = lines.filter((l) => l.includes(' · keyword · '));
          expect(keywordLines).toHaveLength(2);
          const nameLines = lines.filter((l) => l.includes(' · permit · name · '));
          expect(nameLines).toHaveLength(2);
        }
      });
    });
  });
}

// ---------------------------------------------------------------------------------------
// Criterion 4: a keyword record in the evidence file, read and written directly.
// ---------------------------------------------------------------------------------------

describe('criterion 4: the evidence file and the keyword value', () => {
  const FILE_TEXT = read('keywords/evidence.keyword.json');

  const KEYWORD_RECORD: Evidence = {
    id: 'ev-5a1e0c4f2b7d9e3a6c8f1d20',
    source: asSourceId('src-board'),
    authority: 'permit',
    itemKey: P0312,
    url: P0312,
    title: 'Road closure for the lantern parade',
    publishedAt: null,
    firstSeen: '2026-03-15',
    match: KEYWORD_MATCH,
    excerpt: 'Road closure for the lantern parade P-0312 Applicant: Tidewell Lantern Guild.',
    contentHash: '9c'.repeat(32),
  };

  const OFFICE_RECORD: Evidence = {
    id: 'ev-d0c1a2b3e4f5061728394a5b',
    source: asSourceId('src-002'),
    authority: 'official_office',
    itemKey: 'item-77',
    url: null,
    title: 'Notice from the harbor office',
    publishedAt: '2026-03-13T18:30:00.000Z',
    firstSeen: '2026-03-14',
    match: 'role_title',
    excerpt: '… the Harbormaster will open the quay "market" on Saturday …',
    contentHash: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  };

  it('decodes a hand-written file holding a keyword record', () => {
    expect(decodeEvidenceSuccess(JSON.parse(FILE_TEXT))).toEqual([KEYWORD_RECORD, OFFICE_RECORD]);
  });

  it('encodes the records, in either order, to the hand-written text', () => {
    expect(encodeEvidenceFile([OFFICE_RECORD, KEYWORD_RECORD])).toBe(FILE_TEXT);
    expect(encodeEvidenceFile([KEYWORD_RECORD, OFFICE_RECORD])).toBe(FILE_TEXT);
  });

  it('decoding and encoding the file gives the same bytes', () => {
    expect(encodeEvidenceFile(decodeEvidenceSuccess(JSON.parse(FILE_TEXT)))).toBe(FILE_TEXT);
  });

  it('a file written before this change still decodes to its records', () => {
    const old = read('state/evidence.two.json');
    const decoded = decodeEvidenceSuccess(JSON.parse(old));
    expect(decoded.map((record) => record.match)).toEqual(['role_title', 'name']);
    expect(encodeEvidenceFile(decoded)).toBe(old);
  });

  const withMatch = (value: unknown): unknown => {
    const parsed: unknown = JSON.parse(FILE_TEXT);
    if (!isRecord(parsed)) throw new Error('bad fixture');
    const [first, second] = listOf(parsed['evidence']);
    if (!isRecord(first)) throw new Error('bad fixture');
    return { ...parsed, evidence: [{ ...first, match: value }, second] };
  };

  for (const value of ['Keyword', 'keywords', 'term', 'also_match', ' keyword']) {
    it(`refuses match ${JSON.stringify(value)} with invalid_value; keyword is the one new value`, () => {
      const error = decodeEvidenceFailure(withMatch(value));
      expectWellFormedStateError(error, EVIDENCE_PATH);
      expect(plainIssues(error)).toEqual([{ path: 'evidence[0].match', code: 'invalid_value' }]);
    });
  }

  it('accepts each of the three match values', () => {
    for (const value of ['name', 'role_title', 'keyword']) {
      const decoded = decodeEvidenceSuccess(withMatch(value));
      expect(decoded[0]?.match, value).toBe(value);
    }
  });
});
