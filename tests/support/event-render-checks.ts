// Builders, render wrappers and readers for the event sections of the dashboard and the digest
// (docs/decisions/0022). They read only public interfaces: the two renderers, 0017's
// createEvent, and the escaping functions of 0005. Every name, place and host is invented;
// hosts are under .example.
//
// The renderers are called with an input that has the new optional `events` field. Until the
// field exists the call still type-checks (an input with an extra field is assignable), so the
// tests fail at run time only, on their assertions.
import { createEvent, type EventChange, type EventRecord } from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import { renderDashboard } from '../../src/notify/dashboard.js';
import { renderDigest } from '../../src/notify/digest.js';
import { linkDestination } from '../../src/notify/markdown.js';
import {
  makeRecord,
  sectionLines,
  type DashboardInputShape,
  type DigestInputShape,
} from './dashboard-data.js';
import { UNKNOWN_FACTS } from './event-checks.js';
import { inertProblems, stripCodeSpans } from './markdown-scan.js';
import { asUnknown, deepFreeze } from './state-checks.js';

/** DashboardInput as 0022 declares it. */
export interface EventDashboardInput extends DashboardInputShape {
  readonly events?: ReadonlyArray<EventRecord> | null;
}

/** The input of renderDigest as 0022 declares it. */
export interface EventDigestInput extends DigestInputShape {
  readonly events?: ReadonlyArray<EventRecord> | null;
}

const asText = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('the renderer did not return a string');
  return value;
};

export const dashboardWith = (input: EventDashboardInput): string =>
  asText(asUnknown(renderDashboard(input)));

export const digestWith = (input: EventDigestInput): string | null => {
  const value = asUnknown(renderDigest(input));
  return value === null ? null : asText(value);
};

export const ACT = 'Act now';
export const UPCOMING = 'Upcoming appearances';
export const LEADS = 'Leads';
export const WAITING = 'Waiting for you';
export const CHANGED = 'Changed in the last seven days';
export const PAST = 'Recently past';
export const NEW = 'New in the last seven days';
export const EARLIER = 'Earlier leads';
export const HEALTH = 'Source health';

export const EVENT_HEADINGS: ReadonlyArray<string> = [ACT, UPCOMING, LEADS, WAITING, CHANGED, PAST];

/** Rule 2's order of the dashboard's sections when events are given. */
export const HEADINGS_WITH_EVENTS: ReadonlyArray<string> = [
  ACT,
  UPCOMING,
  LEADS,
  WAITING,
  CHANGED,
  NEW,
  EARLIER,
  HEALTH,
  PAST,
];

/** 'evt-' and the head padded with zeros to 24 characters. */
export const eventIdOf = (head: string): string => `evt-${head.padEnd(24, '0')}`;

/** An id as the renderer writes it: a code span with the inner spaces (0005). */
export const idSpan = (id: string): string => `\` ${id} \``;

const BASE: EventRecord = deepFreeze(
  createEvent({
    evidence: makeRecord('00', '2026-03-01'),
    facts: UNKNOWN_FACTS,
    today: '2026-03-01',
  }),
);

/**
 * A record built from 0017's createEvent, with the given fields put over it. By default it is
 * confirmed, scored 90, dated 2026-03-20, with nothing else known. Fields that break 0017's
 * invariants are cast by the caller.
 */
export const makeEvent = (head: string, fields: Partial<EventRecord> = {}): EventRecord =>
  deepFreeze({
    ...BASE,
    id: eventIdOf(head),
    title: `Event ${head}`,
    date: '2026-03-20',
    status: 'confirmed',
    score: 90,
    ...fields,
  });

/** A record with one field overwritten by a value of the wrong type or form. */
export const withRaw = (
  event: EventRecord,
  fields: Readonly<Record<string, unknown>>,
): EventRecord => deepFreeze({ ...event, ...fields } as unknown as EventRecord);

export const change = (
  on: string,
  field: EventChange['field'],
  from: string | null,
  to: string | null,
): EventChange => ({ on, field, from, to });

/** An evidence record with an address, for the Evidence line. */
export const linked = (
  head: string,
  firstSeen: string,
  fields: Partial<Omit<Evidence, 'id' | 'firstSeen' | 'source'>> = {},
): Evidence => {
  const url = `https://notes.harborvale.example/${head}`;
  return deepFreeze(makeRecord(head, firstSeen, { url, ...fields }));
};

/** The `[source](…)` link of an evidence record made by `linked`. */
export const sourceLink = (head: string): string =>
  `[source](https://notes.harborvale.example/${head})`;

/** The `## ` headings of a Markdown file, in order. */
export const headingsOf = (markdown: string): ReadonlyArray<string> => {
  const lines = markdown.split('\n').filter((line) => line.startsWith('## '));
  return lines.map((line) => line.slice(3));
};

/** The list items of a section, each with the indented lines that follow it. */
export const blocksOf = (lines: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> => {
  const blocks: string[][] = [];
  for (const line of lines) {
    if (line.startsWith('- ')) blocks.push([line]);
    else if (line.startsWith('  ')) blocks.at(-1)?.push(line);
  }
  return blocks;
};

/** The blocks of one section of the output. */
export const sectionBlocks = (
  markdown: string,
  heading: string,
): ReadonlyArray<ReadonlyArray<string>> => blocksOf(sectionLines(markdown, heading));

/** The ids of the events listed in a section, in order, read from the end of each head line. */
export const idsIn = (markdown: string, heading: string): ReadonlyArray<string> =>
  sectionBlocks(markdown, heading).map((block) => {
    const head = block[0] ?? '';
    const found = / · ` (evt-[0-9a-f]{24}) `$/.exec(head);
    return found?.[1] ?? 'no id';
  });

/** The block of the event with this id in a section, or null when it is not there. */
export const blockFor = (
  markdown: string,
  heading: string,
  id: string,
): ReadonlyArray<string> | null => {
  const tail = ` · ${idSpan(id)}`;
  const found = sectionBlocks(markdown, heading).find((block) => (block[0] ?? '').endsWith(tail));
  return found ?? null;
};

/** The head line of a block split at its separators, without the list marker and bold. */
export const headParts = (head: string): ReadonlyArray<string> => {
  const found = /^- \*\*(.*?)\*\* · (.*)$/.exec(head);
  if (found === null) throw new Error('not an event head line');
  return [found[1] ?? '', ...(found[2] ?? '').split(' · ')];
};

/** The output with the six event sections removed: what the dashboard was before 0022. */
export const withoutEventSections = (markdown: string): string => {
  const isEvent = (part: string): boolean =>
    EVENT_HEADINGS.some((heading) => part.startsWith(`## ${heading}\n`));
  const parts = markdown.split(/\n(?=## )/);
  return parts.filter((part) => !isEvent(part)).join('\n');
};

// The characters linkDestination keeps, as in tests/support/markdown-scan.ts.
const KEPT = String.raw`[A-Za-z0-9\-._~/?#=%:+,;@]`;
const LABELS = String.raw`\[(?:event|registration|livestream)\]`;
const EVENT_LINK = new RegExp(String.raw`${LABELS}\(((?:${KEPT}|&amp;)*)\)`, 'g');

/**
 * Problems found by 0005's scan of rendered output. The three link texts this note adds are read
 * as the fixed `[source]` link the scan already knows, and only when the destination holds the
 * characters a link destination may hold.
 */
export const eventInertProblems = (
  markdown: string,
  planted: ReadonlyArray<string>,
): ReadonlyArray<string> => inertProblems(markdown.replace(EVENT_LINK, '[source]($1)'), planted);

/** Every link destination outside code spans, whatever its link text. */
export const linkDestinations = (markdown: string): ReadonlyArray<string> =>
  [...stripCodeSpans(markdown).matchAll(/\]\(([^)]*)\)/g)].map((found) => found[1] ?? '');

/** The destination linkDestination gives, or null; read through `unknown`. */
export const destinationOf = (url: string): string | null => {
  const value = asUnknown(linkDestination(url));
  return typeof value === 'string' ? value : null;
};
