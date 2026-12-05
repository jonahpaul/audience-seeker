// Builders, fixed records and render wrappers shared by the dashboard and digest tests
// (docs/decisions/0005). Every name, place, host and user name is invented; hosts are under
// .example. The renderers are read through `unknown`, so a wrong return type fails a test
// instead of slipping through.
import type { HealthState, SourceHealth } from '../../src/domain/health.js';
import type { Evidence } from '../../src/domain/records.js';
import { renderDashboard } from '../../src/notify/dashboard.js';
import { renderDigest } from '../../src/notify/digest.js';
import { asSourceId } from './config-checks.js';
import { asUnknown } from './state-checks.js';

/** DashboardInput, as the note declares it. */
export interface DashboardInputShape {
  readonly today: string;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
  readonly latestDigest: string | null;
}

/** The input of renderDigest, as the note declares it. */
export interface DigestInputShape {
  readonly today: string;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
}

const asText = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('the renderer did not return a string');
  return value;
};

export const dashboard = (input: DashboardInputShape): string =>
  asText(asUnknown(renderDashboard(input)));

export const digest = (input: DigestInputShape): string | null => {
  const value = asUnknown(renderDigest(input));
  return value === null ? null : asText(value);
};

/** 'ev-' and the head padded with zeros to 24 characters. */
export const evidenceId = (head: string): string => `ev-${head.padEnd(24, '0')}`;

type RecordFields = Partial<Omit<Evidence, 'id' | 'source' | 'firstSeen'>> & {
  readonly source?: string;
};

/** A valid record; the fields given replace the defaults. */
export const makeRecord = (
  head: string,
  firstSeen: string,
  fields: RecordFields = {},
): Evidence => {
  const { source, ...rest } = fields;
  return {
    id: evidenceId(head),
    source: asSourceId(source ?? 'src-001'),
    authority: 'major_news',
    itemKey: `item-${head}`,
    url: null,
    title: `Notice ${head}`,
    publishedAt: null,
    firstSeen,
    match: 'name',
    excerpt: 'Mara Quill was named in the notice.',
    contentHash: '5e'.repeat(32),
    ...rest,
  };
};

export const healthOf = (source: string, state: HealthState, since: string): SourceHealth => ({
  source: asSourceId(source),
  state,
  since,
});

/** The calendar date `days` after `date` (negative for before), by UTC arithmetic. */
export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The lines under a `## ` heading, up to the next `## ` heading, without blank lines. */
export const sectionLines = (markdown: string, heading: string): ReadonlyArray<string> => {
  const lines = markdown.split('\n');
  const start = lines.indexOf(`## ${heading}`);
  if (start === -1) throw new Error(`the output has no section ${heading}`);
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((line) => line.startsWith('## '));
  return (next === -1 ? rest : rest.slice(0, next)).filter((line) => line !== '');
};

/** The number of record entries (top-level list items starting with the date) in a section. */
export const entryCount = (lines: ReadonlyArray<string>): number =>
  lines.filter((line) => line.startsWith('- **First seen ')).length;

// The records of the criterion 5 and 11 fixtures. Today is 2026-03-14.

/** New, published, with a link. */
export const RECORD_A = makeRecord('a1', '2026-03-14', {
  source: 'src-001',
  authority: 'major_news',
  url: 'https://news.harborvale.example/2026/03/harbor-festival',
  title: 'Council sets date for harbor festival',
  publishedAt: '2026-03-13T18:30:00.000Z',
  excerpt: 'Mara Quill will speak at the Lantern Hall on Friday.',
});

/** New, same day as A, unknown publishedAt (so after A), no link, a role title match. */
export const RECORD_B = makeRecord('b2', '2026-03-14', {
  source: 'src-002',
  authority: 'official_office',
  match: 'role_title',
  url: null,
  title: 'Harbormaster to open\nthe  `Lantern` fair',
  publishedAt: null,
  excerpt: 'Ask @lanternfair-crew about #12 <b>tickets</b>',
});

/** New, same firstSeen and publishedAt as D; D's id is lower, so D comes first. */
export const RECORD_C = makeRecord('c3', '2026-03-10', {
  source: 'src-003',
  authority: 'wire',
  url: 'https://wire.harborvale.example/item?id=7&lang=en',
  title: 'Quill visits the Saltmarsh library',
  publishedAt: '2026-03-09T07:05:00.000Z',
  excerpt: 'Mara Quill toured the library with ![pic](https://lure.example/p.png) staff.',
});

export const RECORD_D = makeRecord('c1', '2026-03-10', {
  source: 'src-002',
  authority: 'subject_first_party',
  url: 'https://quill.harborvale.example/notes?x=1',
  title: 'Notes from the Saltmarsh visit',
  publishedAt: '2026-03-09T07:05:00.000Z',
  excerpt: 'Mara Quill wrote about the visit.',
});

/** Earlier: the newest publishedAt of the three on 2026-03-01, an http link, a role title. */
export const RECORD_Y = makeRecord('d4', '2026-03-01', {
  source: 'src-006',
  authority: 'organizer_first_party',
  match: 'role_title',
  url: 'http://club.harborvale.example/events/spring',
  title: 'Spring social at the Lantern Hall',
  publishedAt: '2026-03-01T00:00:00.000Z',
  excerpt: 'The Harbormaster will attend the spring social.',
});

/** Earlier: one millisecond before midnight, shown truncated to the minute. */
export const RECORD_E = makeRecord('e5', '2026-03-01', {
  source: 'src-004',
  authority: 'secondary',
  url: 'https://blog.saltmarsh.example/posts/quill-(interview)',
  title: 'Quill | Saltmarsh Weekly',
  publishedAt: '2026-02-28T23:59:59.999Z',
  excerpt: 'Quill said ```be kind``` to the crowd',
});

/** Earlier: every checked field invalid (cast past the types), so each is shown as unknown. */
export const RECORD_X = {
  ...makeRecord('90', '2026-03-01'),
  source: 'SRC 9',
  authority: 'rumor',
  match: 'nickname',
  url: 'javascript:alert(1)',
  title: '',
  publishedAt: '2026-03-04T25:00:00.000Z',
  excerpt: '\u{200B}\u{202E}',
} as unknown as Evidence;

/** Earlier: exactly 89 days before today, the last day of the section. */
export const RECORD_F = makeRecord('f6', '2025-12-15', {
  source: 'src-005',
  authority: 'permit',
  url: 'https://permits.harborvale.example/p/88',
  title: 'Permit 88: stage on Quay Street',
  publishedAt: '2025-12-10T09:00:00.000Z',
  excerpt: 'Applicant named Mara Quill as a speaker.',
});

/** Older: 90 days before today, and one much older. Neither is listed. */
export const RECORD_G = makeRecord('17', '2025-12-14', { title: 'Older notice one' });
export const RECORD_H = makeRecord('18', '2025-06-01', { title: 'Older notice two' });

export const FIXTURE_HEALTH: ReadonlyArray<SourceHealth> = [
  healthOf('src-003', 'format_changed', '2026-03-10'),
  healthOf('src-001', 'ok', '2026-01-01'),
  healthOf('src-002', 'failing', '2026-03-12'),
];

/** The criterion 5 input, its records deliberately out of order. */
export const FIXTURE_INPUT: DashboardInputShape = {
  today: '2026-03-14',
  latestDigest: '2026-03-14',
  evidence: [
    RECORD_H,
    RECORD_C,
    RECORD_E,
    RECORD_B,
    RECORD_X,
    RECORD_G,
    RECORD_F,
    RECORD_A,
    RECORD_Y,
    RECORD_D,
  ],
  health: FIXTURE_HEALTH,
};
