// Criteria 8 to 10 of docs/decisions/0011: a page source is fetched like a feed source, with
// conditional requests, stored validators and `checked` (docs/decisions/0009), and parsed with
// its mapping and its own address as the page address. A matching entry becomes an evidence
// record; a non-matching one is stored nowhere (C18). NotModified and failures behave as for a
// feed; a Malformed page keeps earlier records and shows a format change (C08, C09). An edited
// entry with a link changes its record (0004). The same inputs give the same bytes (C13).
//
// Clock as in run.test.ts: DAY_1 is 2026-03-14T20:00:00Z, which is 2026-03-15 06:00 in the
// configured zone Etc/GMT-10 (UTC+10:00); DAY_2 is one day later. The page source is due on both:
// never checked on DAY_1, and checked in an earlier slot on DAY_2. The candidate page source is
// never fetched (C17). Every name, place and host is invented; hosts are under .example.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { run } from '../../src/pipeline/run.js';
import { isRecord } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  FETCH_ERROR_CLASSES,
  fetched,
  fetchFailure,
  linesOf,
  memoryStore,
  NOT_MODIFIED,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

interface RunSummaryShape {
  readonly sources: number;
  readonly failed: number;
  readonly items: number;
  readonly matched: number;
  readonly stored: number;
}

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const parsed = (text: string | undefined): Record<string, unknown> => {
  const value: unknown = JSON.parse(text ?? 'null');
  if (!isRecord(value)) throw new Error('expected a JSON object');
  return value;
};

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** 'ev-' and the first 24 hex characters of SHA-256 over the source id, a line feed and the key. */
const evidenceIdOf = (source: string, key: string): string =>
  `ev-${sha256(`${source}\n${key}`).slice(0, 24)}`;

/** The key of an entry without a kept link. */
const hashKey = (text: string): string => `sha256:${sha256(text.replace(/\s+/gu, ' ').trim())}`;

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;

const PAGE_URL = 'https://club.varrowick.example/events/';
const HALL_URL = 'https://hall.varrowick.example/whats-on/';
const CLUB_ETAG = '"club-41"';
const CLUB_MODIFIED = 'Sat, 14 Mar 2026 18:00:00 GMT';

const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';
const DIGEST_2 = 'digest/2026-03-16.md';

const PAGE_BODY = read('page/club-events.html.txt');

const REGATTA_URL = 'https://club.varrowick.example/events/regatta-opening/';
const SWIM_URL = 'https://club.varrowick.example/events/harbour-swim/';
const LANTERN_TEXT = 'Lantern walk Mara Quill joins the lantern walk along the quay.';
const LANTERN_KEY = hashKey(LANTERN_TEXT);

const MAPPING = {
  container: 'main .event-list',
  item: 'article.event',
  title: 'h3',
  link: 'a.more',
};

const SOURCES = {
  tick_minutes: 30,
  time_zone: 'Etc/GMT-10',
  sources: [
    {
      id: 'src-club',
      status: 'active',
      adapter: 'page',
      url: PAGE_URL,
      cadence_minutes: 30,
      authority: 'organizer_first_party',
      role_titles_apply: false,
      page: MAPPING,
    },
    {
      id: 'src-hall',
      status: 'candidate',
      adapter: 'page',
      url: HALL_URL,
      cadence_minutes: 30,
      authority: 'secondary',
      role_titles_apply: false,
      page: MAPPING,
    },
  ],
};

/** The fixture page after a text replacement that must take place. */
const replaced = (body: string, from: string, to: string): string => {
  if (!body.includes(from)) throw new Error('the replacement does not apply to the fixture');
  return body.replace(from, to);
};

const OLD_HEADING = '<h3>Mara Quill opens the regatta</h3>';
const NEW_HEADING = '<h3>Mara Quill opens the spring regatta</h3>';
const SWIM_ENTRY = [
  '<article class="event">',
  '<h3>Harbour swim</h3>',
  '<p>Mara Quill swims across the harbour for the lifeboat fund.</p>',
  '<a class="more" href="harbour-swim/">Read more</a>',
  '</article>',
  '</section>',
].join('\n');

/** The fixture with the regatta entry edited (same link) and a new matching entry with a link. */
const RETITLED_BODY = replaced(PAGE_BODY, OLD_HEADING, NEW_HEADING);
const EDITED_BODY = replaced(RETITLED_BODY, '</section>', SWIM_ENTRY);

function setup(body: string = PAGE_BODY) {
  const fetcher = testFetcher(
    new Map<string, FetchAnswer>([
      [PAGE_URL, fetched(body, CLUB_ETAG, CLUB_MODIFIED)],
      [HALL_URL, fetched(body, null, null)],
    ]),
  );
  const store = memoryStore([
    ['config/sources.json', canonicalText(SOURCES)],
    ['config/subject.json', read('run/config/subject.json')],
  ]);
  const sink = collectingSink();
  const layer = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
  return { fetcher, store, sink, layer };
}
type Env = ReturnType<typeof setup>;

const runAt = (env: Env, at: number): Effect.Effect<RunSummaryShape, unknown> => {
  return Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(run, env.layer);
  });
};

const summaryOf = (
  sources: number,
  failed: number,
  items: number,
  matched: number,
  stored: number,
): RunSummaryShape => ({ sources, failed, items, matched, stored });

/** Each source_failed line as 'source adapter error_class'. */
const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  return linesOf(lines, 'source_failed').map((line) => {
    const fields = [line['source'], line['adapter'], line['error_class']];
    return fields.map(textOf).join(' ');
  });
};

/** The stored evidence records of the page source, sorted by item key. */
const clubRecords = (env: Env): ReadonlyArray<Record<string, unknown>> => {
  const all = listOf(parsed(env.store.files.get(EVIDENCE))['evidence']);
  const mine = all.filter(isRecord).filter((record) => record['source'] === 'src-club');
  return [...mine].sort((a, b) => textOf(a['item_key']).localeCompare(textOf(b['item_key'])));
};

const recordWithKey = (env: Env, key: string): Record<string, unknown> => {
  const found = clubRecords(env).find((record) => record['item_key'] === key);
  if (found === undefined) throw new Error('expected a stored record for the key');
  return found;
};

const markersOf = (env: Env): unknown => {
  const entries = listOf(parsed(env.store.files.get(MARKERS))['sources']);
  return entries.find((entry) => isRecord(entry) && entry['source'] === 'src-club');
};

const healthText = (since: string, state: string): string =>
  canonicalText({ sources: [{ since, source: 'src-club', state }], version: 1 });

const MARKERS_DAY_1 = {
  checked: '2026-03-14T20:00:00.000Z',
  etag: CLUB_ETAG,
  last_modified: CLUB_MODIFIED,
  source: 'src-club',
};

const NEEDLES: ReadonlyArray<string> = [
  'varrowick',
  'orrinsby',
  'mara quill',
  'quill',
  'regatta',
  'lantern',
  'net mending',
  'club-41',
  'sha256:',
  'main .event-list',
  'article.event',
];

const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of NEEDLES) expect(lower.includes(needle), `log: ${needle}`).toBe(false);
  }
};

const REGATTA_RECORD = {
  authority: 'organizer_first_party',
  first_seen: '2026-03-15',
  id: evidenceIdOf('src-club', REGATTA_URL),
  item_key: REGATTA_URL,
  match: 'name',
  published_at: null,
  source: 'src-club',
  title: 'Mara Quill opens the regatta',
  url: REGATTA_URL,
};

const LANTERN_RECORD = {
  authority: 'organizer_first_party',
  first_seen: '2026-03-15',
  id: evidenceIdOf('src-club', LANTERN_KEY),
  item_key: LANTERN_KEY,
  match: 'name',
  published_at: null,
  source: 'src-club',
  title: 'Lantern walk',
  url: PAGE_URL,
};

describe('criterion 8: a page source in the run', () => {
  it.effect('is requested once; its matching entries become records with their links', () => {
    const env = setup();
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      // Three entries in the container (the one outside is not read); two mention the subject.
      expect(summary).toEqual(summaryOf(1, 0, 3, 2, 2));
      expect(env.fetcher.requests).toEqual([{ url: PAGE_URL, etag: null, lastModified: null }]);
      const records = clubRecords(env);
      expect(records).toHaveLength(2);
      // Sorted by item key: the https link sorts before 'sha256:'.
      expect(records).toMatchObject([REGATTA_RECORD, LANTERN_RECORD]);
      for (const record of records) {
        expect(textOf(record['content_hash'])).toMatch(/^[0-9a-f]{64}$/);
      }
      expect(env.store.files.get(HEALTH)).toBe(healthText('2026-03-15', 'ok'));
      expect(markersOf(env)).toEqual(MARKERS_DAY_1);
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expectSafeLog(env.sink.lines);
    });
  });

  it.effect('the next fetch sends the stored validators', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const evidenceBefore = env.store.files.get(EVIDENCE);
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(1, 0, 3, 2, 0));
      expect(env.fetcher.requests).toEqual([
        { url: PAGE_URL, etag: null, lastModified: null },
        { url: PAGE_URL, etag: CLUB_ETAG, lastModified: CLUB_MODIFIED },
      ]);
      expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
    });
  });

  it.effect('stores nothing of the entry that does not match, nor of the page', () => {
    const env = setup();
    const absent = [
      'Net mending',
      'net-mending',
      'twine',
      'noticeboard',
      'teaser',
      'Varrowick Rowing Club',
      'Quay Road',
      '<article',
      '<h3>',
      'class="event"',
    ];
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.store.writes.length).toBeGreaterThan(0);
      const written = [...env.store.files.values()].join('\n');
      for (const text of absent) expect(written.includes(text), text).toBe(false);
    });
  });

  it.effect('NotModified: records, validators and health stay; the check moves', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const evidenceBefore = env.store.files.get(EVIDENCE);
      env.fetcher.answers.set(PAGE_URL, NOT_MODIFIED);
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(1, 0, 0, 0, 0));
      expect(env.fetcher.requests.slice(1)).toEqual([
        { url: PAGE_URL, etag: CLUB_ETAG, lastModified: CLUB_MODIFIED },
      ]);
      expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
      expect(env.store.files.get(HEALTH)).toBe(healthText('2026-03-15', 'ok'));
      expect(markersOf(env)).toEqual({ ...MARKERS_DAY_1, checked: '2026-03-15T20:00:00.000Z' });
      expect(failuresOf(env.sink.lines)).toEqual([]);
    });
  });

  // rate_limited moves `checked` (docs/decisions/0012); its case is in run.rate-limit.test.ts.
  for (const errorClass of FETCH_ERROR_CLASSES.filter((e) => e !== 'rate_limited')) {
    it.effect(`a ${errorClass} failure keeps records and markers and shows failing`, () => {
      const env = setup();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidenceBefore = env.store.files.get(EVIDENCE);
        env.fetcher.answers.set(PAGE_URL, fetchFailure(errorClass));
        const linesBefore = env.sink.lines.length;
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
        expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
        expect(clubRecords(env)).toHaveLength(2);
        expect(env.store.files.get(HEALTH)).toBe(healthText('2026-03-16', 'failing'));
        expect(markersOf(env)).toEqual(MARKERS_DAY_1);
        const failures = failuresOf(env.sink.lines.slice(linesBefore));
        expect(failures).toEqual([`src-club page ${errorClass}`]);
        expectSafeLog(env.sink.lines);
      });
    });
  }

  const calendar = [
    '<html><body><main>',
    '<ul class="calendar"><li>Mara Quill at the quay</li></ul>',
    '</main></body></html>',
  ].join('\n');
  const malformed: ReadonlyArray<readonly [string, string]> = [
    ['a page whose layout changed', calendar],
    ['an empty body', ''],
    ['a JSON body', '[{"id": 1, "title": "Mara Quill at the quay"}]'],
    ['a page with the old list outside main', PAGE_BODY.replaceAll('main>', 'div>')],
  ];
  for (const [name, body] of malformed) {
    it.effect(`${name}: earlier records stay and health shows a format change`, () => {
      const env = setup();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidenceBefore = env.store.files.get(EVIDENCE);
        env.fetcher.answers.set(PAGE_URL, fetched(body, '"moved-1"', null));
        const linesBefore = env.sink.lines.length;
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
        expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
        expect(clubRecords(env)).toHaveLength(2);
        expect(env.store.files.get(HEALTH)).toBe(healthText('2026-03-16', 'format_changed'));
        // A malformed answer never updates the stored markers, even when it carries new ones.
        expect(markersOf(env)).toEqual(MARKERS_DAY_1);
        const digest = env.store.files.get(DIGEST_2) ?? '';
        expect(digest.split('\n')).toContain('- ` src-club `: format changed since 2026-03-16');
        const failures = failuresOf(env.sink.lines.slice(linesBefore));
        expect(failures).toEqual(['src-club page malformed']);
        expectSafeLog(env.sink.lines);
      });
    });
  }

  it.effect('a container without entries the next day is a quiet success, not a failure', () => {
    const env = setup();
    const start = PAGE_BODY.indexOf('<section class="event-list">');
    const end = PAGE_BODY.indexOf('</section>');
    const list = PAGE_BODY.slice(start, end);
    const quiet = replaced(PAGE_BODY, list, '<section class="event-list"><p>None planned.</p>');
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const evidenceBefore = env.store.files.get(EVIDENCE);
      env.fetcher.answers.set(PAGE_URL, fetched(quiet, '"club-42"', null));
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(1, 0, 0, 0, 0));
      expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
      expect(env.store.files.get(HEALTH)).toBe(healthText('2026-03-15', 'ok'));
      expect(failuresOf(env.sink.lines)).toEqual([]);
    });
  });

  it.effect('an entry with a script, an image, a frame and a form makes no other request', () => {
    const flag = 'PLANTEDrunexecutedflag';
    const relay = 'https://relay.varrowick.example';
    const active = [
      '<article class="event">',
      '<h3>Mara Quill hosts the quiz night</h3>',
      `<script>globalThis.${flag} = true; fetch("${relay}/script");</script>`,
      `<img src="${relay}/pixel.png" onerror="globalThis.${flag} = true">`,
      `<iframe src="${relay}/frame"></iframe>`,
      `<form action="${relay}/submit" method="post"><input name="team" value="gulls"></form>`,
      '<p>Teams of four.</p>',
      '</article>',
      '</section>',
    ].join('\n');
    const env = setup(replaced(PAGE_BODY, '</section>', active));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 4, 3, 3));
      expect(env.fetcher.requests).toEqual([{ url: PAGE_URL, etag: null, lastModified: null }]);
      expect(Reflect.get(globalThis, flag)).toBeUndefined();
      const written = [...env.store.files.values()].join('\n');
      for (const text of ['relay.varrowick', 'pixel.png', 'gulls', flag]) {
        expect(written.includes(text), text).toBe(false);
      }
    });
  });
});

describe('criterion 9: the next fetch after an edit', () => {
  it.effect('an edited entry with a link changes its record; a new matching one adds one', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const regattaBefore = recordWithKey(env, REGATTA_URL);
      const lanternBefore = recordWithKey(env, LANTERN_KEY);
      env.fetcher.answers.set(PAGE_URL, fetched(EDITED_BODY, '"club-42"', null));

      const summary = yield* runAt(env, DAY_2);
      // Four entries, three mention the subject; one record changed and one added.
      expect(summary).toEqual(summaryOf(1, 0, 4, 3, 2));
      expect(clubRecords(env)).toHaveLength(3);

      const regatta = recordWithKey(env, REGATTA_URL);
      expect(regatta['id']).toBe(regattaBefore['id']);
      expect(regatta['id']).toBe(evidenceIdOf('src-club', REGATTA_URL));
      expect(regatta['content_hash']).not.toBe(regattaBefore['content_hash']);
      expect(textOf(regatta['content_hash'])).toMatch(/^[0-9a-f]{64}$/);
      expect(regatta['first_seen']).toBe('2026-03-15');
      expect(regatta['title']).toBe('Mara Quill opens the spring regatta');
      expect(regatta['url']).toBe(REGATTA_URL);

      expect(recordWithKey(env, LANTERN_KEY)).toEqual(lanternBefore);

      expect(recordWithKey(env, SWIM_URL)).toMatchObject({
        authority: 'organizer_first_party',
        first_seen: '2026-03-16',
        id: evidenceIdOf('src-club', SWIM_URL),
        item_key: SWIM_URL,
        match: 'name',
        published_at: null,
        source: 'src-club',
        title: 'Harbour swim',
        url: SWIM_URL,
      });
      expect(markersOf(env)).toEqual({
        checked: '2026-03-15T20:00:00.000Z',
        etag: '"club-42"',
        last_modified: null,
        source: 'src-club',
      });
    });
  });

  it.effect('an edited entry without a link makes a new record beside the old one', () => {
    const env = setup();
    const reworded = replaced(PAGE_BODY, 'along the quay.', 'along the old quay.');
    const rewordedText = LANTERN_TEXT.replace('the quay.', 'the old quay.');
    const rewordedKey = hashKey(rewordedText);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const lanternBefore = recordWithKey(env, LANTERN_KEY);
      env.fetcher.answers.set(PAGE_URL, fetched(reworded, '"club-43"', null));
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(1, 0, 3, 2, 1));
      expect(clubRecords(env)).toHaveLength(3);
      expect(recordWithKey(env, LANTERN_KEY)).toEqual(lanternBefore);
      expect(recordWithKey(env, rewordedKey)).toMatchObject({
        first_seen: '2026-03-16',
        id: evidenceIdOf('src-club', rewordedKey),
        url: PAGE_URL,
      });
    });
  });
});

describe('criterion 10: determinism (C13)', () => {
  /** Two runs over the same inputs: the original page on DAY_1, the edited page on DAY_2. */
  const twoDays = (env: Env) =>
    Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.fetcher.answers.set(PAGE_URL, fetched(EDITED_BODY, '"club-42"', null));
      yield* runAt(env, DAY_2);
    });

  it.effect('the same page, configuration, state and clock give byte-identical files', () => {
    const first = setup();
    const second = setup();
    return Effect.gen(function* () {
      yield* twoDays(first);
      yield* twoDays(second);
      const paths = [...first.store.files.keys()].sort();
      expect([...second.store.files.keys()].sort()).toEqual(paths);
      for (const path of paths) {
        expect(second.store.files.get(path), path).toBe(first.store.files.get(path));
      }
      expect(second.store.writes).toEqual(first.store.writes);
      expect(second.sink.lines).toEqual(first.sink.lines);
    });
  });

  it.effect('a run over the state the first run left, in the same slot, writes nothing', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      yield* runAt(env, DAY_1);
      expect(env.store.writes.length).toBe(writes);
      expect(env.store.files).toEqual(files);
    });
  });

  it.effect('the same page fetched again the next day changes no evidence byte', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const evidence = env.store.files.get(EVIDENCE);
      const health = env.store.files.get(HEALTH);
      yield* runAt(env, DAY_2);
      expect(env.fetcher.requests).toHaveLength(2);
      expect(env.store.files.get(EVIDENCE)).toBe(evidence);
      expect(env.store.files.get(HEALTH)).toBe(health);
      expect(env.store.writes.filter((write) => write.path === EVIDENCE)).toHaveLength(1);
    });
  });
});
