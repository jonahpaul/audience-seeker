// docs/decisions/0014, "Added after the review": rule 1 is held twice. Decoding refuses terms on a
// source that is not a lead; makeEvidence also passes a source's terms on only when its
// authority is `permit`, so a hand-built source with terms and another authority stores nothing
// because of them. A name still makes a record there, as before.
// Every name, term and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';

import type { Source, SourceAuthority } from '../../src/domain/config.js';
import { makeEvidence, type FeedItem } from '../../src/domain/records.js';
import type { SubjectConfig } from '../../src/domain/subject.js';
import { asSourceId } from '../support/config-checks.js';

const SUBJECT: SubjectConfig = { names: ['Mara Quill'], roleTitles: [], excerptChars: 280 };

const sourceWith = (authority: SourceAuthority): Source => ({
  id: asSourceId('src-401'),
  status: 'active',
  adapter: 'feed',
  url: 'https://notices.wrenhollow.example/feed.xml',
  cadenceMinutes: 60,
  authority,
  roleTitlesApply: false,
  alsoMatch: ['lantern parade'],
});

const TERM_ONLY: FeedItem = {
  key: 'notice-1',
  url: 'https://notices.wrenhollow.example/n/1',
  title: 'Road closure',
  text: 'For the lantern parade on Friday.',
  publishedAt: null,
};

const NAMED: FeedItem = {
  ...TERM_ONLY,
  key: 'notice-2',
  text: 'Mara Quill will open the lantern parade on Friday.',
};

const recordOf = (item: FeedItem, authority: SourceAuthority) =>
  makeEvidence({
    item,
    source: sourceWith(authority),
    subject: SUBJECT,
    timeZone: 'Etc/UTC',
    today: '2026-03-14',
  });

const OTHER_AUTHORITIES: ReadonlyArray<SourceAuthority> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
];

describe('makeEvidence uses terms only on a permit source (0014, rule 1 held twice)', () => {
  it('a permit source keeps a term-only entry as a keyword record', () => {
    expect(recordOf(TERM_ONLY, 'permit')?.match).toBe('keyword');
  });

  for (const authority of OTHER_AUTHORITIES) {
    it(`a hand-built ${authority} source with terms keeps nothing because of them`, () => {
      expect(recordOf(TERM_ONLY, authority)).toBeNull();
    });

    it(`a hand-built ${authority} source with terms still keeps a name record`, () => {
      const record = recordOf(NAMED, authority);
      expect(record?.match).toBe('name');
      expect(record?.authority).toBe(authority);
    });
  }
});
