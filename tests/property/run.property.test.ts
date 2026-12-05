// Log safety of the collection run (C16): docs/decisions/0006, acceptance criterion 11, the
// seeded property. Each case plants one generated token in every fetched field (titles, text,
// links, keys, dates, markers, a malformed body), in the configuration (an address and a
// subject name) and in stored state, runs the pipeline with the test layers and a fixed clock,
// and checks that no log line holds the token and that every line keeps to the allow-list.
// Cases come from fc.sample with the suite's seed, because the run needs the test clock that
// it.effect provides; a failure names the case and its token, and PBT_SEED replays it.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';
import fc from 'fast-check';

import { run } from '../../src/pipeline/run.js';
import { pbtRuns, pbtSeed } from '../support/pbt.js';
import {
  allowListViolation,
  collectingSink,
  FETCH_ERROR_CLASSES,
  fetched,
  fetchFailure,
  memoryStore,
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

interface RunFailureShape {
  readonly _tag: 'RunFailure';
  readonly errorClass: 'config' | 'storage' | 'internal';
}

// 2026-03-14T20:00:00Z. Both sources below are due: the state has no markers file, so neither
// was ever checked (docs/decisions/0009).
const AT = Date.UTC(2026, 2, 14, 20, 0, 0, 0);

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

type RunEffect = Effect.Effect<RunSummaryShape, RunFailureShape>;

const xml = (text: string): string => {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
};

type SecondOutcome = 'ok' | 'malformed' | (typeof FETCH_ERROR_CLASSES)[number];

interface Case {
  readonly token: string;
  readonly second: SecondOutcome;
}

const caseArbitrary: fc.Arbitrary<Case> = fc.record({
  token: fc.stringMatching(/^[a-z]{3}[0-9]{3}[a-z]{3}$/),
  second: fc.constantFrom<SecondOutcome>('ok', 'malformed', ...FETCH_ERROR_CLASSES),
});

const filesFor = (token: string): Array<readonly [string, string]> => {
  const sources = {
    tick_minutes: 30,
    time_zone: 'Etc/UTC',
    sources: [
      {
        id: 'src-one',
        status: 'active',
        adapter: 'feed',
        url: `https://${token}.harborvale.example/feed.xml`,
        cadence_minutes: 30,
        authority: 'major_news',
        role_titles_apply: false,
      },
      {
        id: 'src-two',
        status: 'active',
        adapter: 'feed',
        url: `https://bulletin.saltmarsh.example/${token}/atom.xml`,
        cadence_minutes: 60,
        authority: 'secondary',
        role_titles_apply: false,
      },
    ],
  };
  const subject = { names: ['Mara Quill', `Quill ${token}`], role_titles: [], excerpt_chars: 280 };
  const evidence = {
    evidence: [
      {
        authority: 'major_news',
        content_hash: 'ab'.repeat(32),
        excerpt: `Mara Quill spoke with ${token} at the pier.`,
        first_seen: '2026-03-01',
        id: 'ev-0123456789abcdef01234567',
        item_key: `item-${token}`,
        match: 'name',
        published_at: null,
        source: 'src-one',
        title: `Earlier notice ${token}`,
        url: `https://ledger.harborvale.example/${token}`,
      },
    ],
    version: 1,
  };
  return [
    ['config/sources.json', canonicalText(sources)],
    ['config/subject.json', canonicalText(subject)],
    ['state/evidence.json', canonicalText(evidence)],
  ];
};

const rssFor = (token: string): string => {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0"><channel>',
    `<title>${token} Ledger</title>`,
    `<link>https://ledger.harborvale.example/${token}</link>`,
    '<item>',
    `<title>Mara Quill meets ${token}</title>`,
    `<link>https://ledger.harborvale.example/${token}/story</link>`,
    `<guid isPermaLink="false">tag:${token}</guid>`,
    `<pubDate>${token}</pubDate>`,
    `<description>${xml(`<p>Quill ${token} spoke at the Lantern Hall.</p>`)}</description>`,
    '</item>',
    '<item>',
    `<title>Ferry notice ${token}</title>`,
    `<link>https://ledger.harborvale.example/ferry/${token}</link>`,
    `<description>Boats leave at nine. ${token}</description>`,
    '</item>',
    '</channel></rss>',
  ];
  return lines.join('\n');
};

const atomFor = (token: string): string => {
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `<title>${token} Bulletin</title><id>urn:${token}</id>`,
    '<updated>2026-03-14T12:00:00Z</updated>',
    '<entry>',
    `<title type="html">${xml(`<b>${token}</b> and Mara Quill`)}</title>`,
    `<link href="https://bulletin.saltmarsh.example/${token}"/>`,
    `<id>tag:bulletin.saltmarsh.example,2026:${token}</id>`,
    `<published>${token}</published>`,
    `<summary>Summary for ${token}.</summary>`,
    '</entry>',
    '</feed>',
  ];
  return lines.join('\n');
};

const secondAnswer = (c: Case): FetchAnswer => {
  const etag = `"${c.token}"`;
  if (c.second === 'ok') return fetched(atomFor(c.token), etag, `${c.token} GMT`);
  if (c.second === 'malformed') {
    return fetched(`<html><body>${c.token} &nope; Mara Quill</body></html>`, etag, null);
  }
  return fetchFailure(c.second);
};

const answersFor = (c: Case): Map<string, FetchAnswer> => {
  const first = fetched(rssFor(c.token), `W/"${c.token}"`, c.token);
  return new Map<string, FetchAnswer>([
    [`https://${c.token}.harborvale.example/feed.xml`, first],
    [`https://bulletin.saltmarsh.example/${c.token}/atom.xml`, secondAnswer(c)],
  ]);
};

describe('log safety of the run (criterion 11, C16)', () => {
  it.effect('a token planted in fetched text, configuration and state reaches no log line', () =>
    Effect.gen(function* () {
      const cases = fc.sample(caseArbitrary, { seed: pbtSeed(), numRuns: pbtRuns() });
      for (const [index, c] of cases.entries()) {
        const fetcher = testFetcher(answersFor(c));
        const store = memoryStore(filesFor(c.token));
        const sink = collectingSink();
        const layer = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
        const program: RunEffect = Effect.provide(run, layer);
        yield* TestClock.setTime(AT);
        const summary = yield* program;
        const label = `case ${String(index)}, token ${c.token}, ${c.second}`;
        expect(summary.sources, label).toBe(2);
        expect(summary.matched, label).toBeGreaterThan(0);
        expect(fetcher.requests, label).toHaveLength(2);
        expect(sink.lines.length, label).toBeGreaterThan(0);
        for (const line of sink.lines) {
          expect(allowListViolation(line), `${label}: ${line}`).toBeNull();
          expect(line.toLowerCase().includes(c.token), label).toBe(false);
        }
      }
    }),
  );
});
