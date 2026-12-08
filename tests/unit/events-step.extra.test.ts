// An implementer's extra test for docs/decisions/0021, "Settled while the tests were written":
// the lists eventsStep returns are sorted by id. tests/unit/events-step.test.ts sorts the result
// before comparing, so it does not pin this.
//
// Breakage it catches: dropping the final sort of the signals list in src/pipeline/events-step.ts
// (the list then comes back in the order the stored and read signals were met: 9, 5, 2), or
// returning the events in any order other than by id.
//
// Every value is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';

import type { EventSignal } from '../../src/domain/event-signal.js';
import type { EventsConfig } from '../../src/domain/events-config.js';
import type { Evidence } from '../../src/domain/records.js';
import type { StoredSignal } from '../../src/domain/signals.js';
import { eventsStep, type ReadSignal } from '../../src/pipeline/events-step.js';
import { asSourceId } from '../support/config-checks.js';
import { facts } from '../support/match-checks.js';
import { evId, hashOf } from '../support/score-checks.js';
import { deepFreeze } from '../support/state-checks.js';

const CONFIG: EventsConfig = {
  windowDays: 120,
  officeEnds: null,
  places: [],
  ticketHosts: [],
  videoHosts: [],
  listingSources: [],
};

const record = (n: number): Evidence => ({
  id: evId(n),
  source: asSourceId(`src-${String(n)}`),
  authority: 'organizer_first_party',
  itemKey: `item-${String(n)}`,
  url: `https://feed${String(n)}.harborvale.example/a`,
  title: `Harbor notice ${String(n)}`,
  publishedAt: '2026-12-01T09:00:00.000Z',
  firstSeen: '2026-12-07',
  match: 'name',
  excerpt: 'Mara Quill will speak at the harbor.',
  contentHash: hashOf(n),
});

const signal = (title: string, date: string, city: string): EventSignal => ({
  facts: facts({ title, date, city }),
  wording: 'plain',
  attributed: false,
  notice: null,
});

/** Three occasions that are nothing alike, so each is its own event. */
const OCCASIONS: ReadonlyArray<readonly [number, EventSignal]> = [
  [5, signal('Quay lantern walk', '2026-12-14', 'Old Quay')],
  [2, signal('Harbor festival talk', '2027-01-09', 'Harborvale')],
  [7, signal('Tide pavilion supper', '2026-12-20', 'Saltmarsh')],
];

const STORED_9: StoredSignal = {
  id: evId(9),
  contentHash: hashOf(9),
  wording: 'hedged',
  attributed: false,
  livestream: false,
  notice: null,
};

const isSortedById = (list: ReadonlyArray<{ readonly id: string }>): boolean =>
  list.every((item, index) => index === 0 || (list[index - 1]?.id ?? '') < item.id);

describe('eventsStep returns both lists sorted by id (0021, "Settled")', () => {
  for (const reversed of [false, true]) {
    it(`events and signals in id order, the input ${reversed ? 'reversed' : 'as given'}`, () => {
      const occasions = reversed ? [...OCCASIONS].reverse() : OCCASIONS;
      const evidence = [record(9), ...occasions.map(([n]) => record(n))];
      const read: ReadonlyArray<ReadSignal> = occasions.map(([n, one]) => ({
        evidenceId: evId(n),
        signal: one,
      }));
      const result = eventsStep(
        deepFreeze({
          config: CONFIG,
          today: '2026-12-07',
          events: [],
          signals: [STORED_9],
          evidence,
          read,
          unread: [],
        }),
      );
      expect(result.signals.map((one) => one.id)).toEqual([evId(2), evId(5), evId(7), evId(9)]);
      expect(result.events).toHaveLength(3);
      expect(isSortedById(result.events)).toBe(true);
    });
  }
});
