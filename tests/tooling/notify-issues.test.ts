// The alert delivery script: docs/decisions/0026-delivering-alerts.md, part B, rules 1 to 9 and
// acceptance criteria 1 to 9 (criterion 10, the workflow step, is in workflows.notifier.test.ts).
// The title forms are those of docs/decisions/0025, rule 8. A key is valid in its form alone
// (`alert-` and 24 lower-case hex characters), and no two alerts of a file may share one: the
// script cannot recompute a key, so nothing here does.
//
// `deliver` is called with a recording fetch that answers as the issue service would, a fixed
// `now` and a temporary folder standing for the private checkout; no test reaches the network.
// The command form is run only for the cases that end before any request (criterion 8), in a
// child process whose `fetch` is blocked and whose environment holds only PATH and the variables
// under test. Every name, repository, credential and marker below is invented.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type AlertKind,
  type Alerts,
  alertsFile,
  API,
  canonical,
  createdIssue,
  type DeliverInput,
  type DeliverOutput,
  type DeliverResult,
  emptyFolder,
  folderWith,
  folderWithAlerts,
  forbiddenFetch,
  issue,
  ISSUES_PATH,
  json,
  KINDS,
  linkTo,
  loadScript,
  makeAlert,
  makeAlerts,
  MISSING,
  outcome,
  OUTPUT_KEYS,
  plainIssues,
  type Recorder,
  recordingFetch,
  removeFolders,
  REPO,
  SCRIPT_PATH,
  type SentRequest,
  type Service,
  service,
  type ServiceScript,
  type StoredAlert,
  TITLE_WORD,
} from '../support/notify-checks.js';

afterEach(() => {
  removeFolders();
  vi.restoreAllMocks();
});

const DAY_MS = 86_400_000;
const NOW = Date.parse('2031-07-10T12:00:00.000Z');
const CREDENTIAL = ['cred', 'invented', '5c1e'].join('-');
const INVALID_TEXT = '{"alerts": [';
const MONTH = '2031-08, day unknown';
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

type Folder = () => string;
type Options = Partial<DeliverInput>;
type Over = Options & Pick<DeliverInput, 'folder' | 'fetch'>;
type Requests = ReadonlyArray<SentRequest>;

/** Calls `deliver` with a valid credential, REPO, no dry run and NOW, then `over`. */
const deliver = async (over: Over): Promise<DeliverOutput> => {
  const script = await loadScript();
  return script.deliver({ token: CREDENTIAL, repo: REPO, dryRun: false, now: NOW, ...over });
};

/** Delivers a file holding `alerts` with the fake. */
const send = (alerts: ReadonlyArray<unknown>, fake: Recorder): Promise<DeliverOutput> => {
  return deliver({ folder: folderWithAlerts(alerts), fetch: fake.fetch });
};

/** For each creation, the key of the alert its body holds, in the order of the creations. */
const keysSent = (creations: Requests, alerts: Alerts): ReadonlyArray<string> => {
  return creations.map((request) => {
    const body = request.body ?? '';
    return alerts.find((alert) => body.includes(alert.key))?.key ?? 'none';
  });
};

const keysOf = (alerts: Alerts): ReadonlyArray<string> => alerts.map((alert) => alert.key);

/** The pages the listing asked for, in order. */
const pagesAsked = (fake: Service): ReadonlyArray<string | null> => {
  return fake.listings().map((request) => request.url.searchParams.get('page'));
};

/** `count` full pages of issues whose bodies hold no key. */
const fullPages = (count: number): ReadonlyArray<ReadonlyArray<unknown>> => {
  return Array.from({ length: count }, (_, p) => plainIssues(100, p * 100 + 1));
};

/** A fetch for any repository: every listing is empty, every creation is a 201. */
const anyRepository = (): Recorder => {
  return recordingFetch((request) => {
    if (request.method === 'POST') return json({ number: 1, state: 'open' }, 201);
    return json([]);
  });
};

// ---------------------------------------------------------------------------------------------
// Criterion 1: the refusals of rule 1, in order, each before any request.

describe('0026 criterion 1: the order of refusals (rule 1)', () => {
  const due = (): string => folderWithAlerts(makeAlerts(2));
  const stale = (): string => folderWithAlerts(makeAlerts(2, { day: '2031-06-01' }));
  const empty = (): string => folderWithAlerts([]);
  const invalid = (): string => folderWith(INVALID_TEXT);
  const noState = (): string => emptyFolder();
  const noFile = (): string => {
    const folder = emptyFolder();
    mkdirSync(join(folder, 'state'));
    return folder;
  };
  const dry = { dryRun: true };
  const noToken = { token: '' };
  const badRepo = { repo: 'x' };
  const staleOk = outcome('ok', { stale: 2 });
  const noTokenDue = outcome('no_token', { due: 2 });

  type Row = readonly [label: string, folder: Folder, over: Options, expected: DeliverOutput];
  const rows: ReadonlyArray<Row> = [
    ['a dry run with due alerts', due, dry, outcome('dry_run')],
    ['a dry run with an invalid file', invalid, dry, outcome('dry_run')],
    ['a dry run with no file', noState, dry, outcome('dry_run')],
    ['a dry run with no token', due, { ...dry, ...noToken }, outcome('dry_run')],
    ['a dry run with a bad repository', due, { ...dry, ...badRepo }, outcome('dry_run')],
    ['no state folder', noState, {}, outcome('no_file')],
    ['a state folder without the file', noFile, {}, outcome('no_file')],
    ['no file and no token', noFile, noToken, outcome('no_file')],
    ['no file and a bad repository', noFile, badRepo, outcome('no_file')],
    ['an invalid file', invalid, {}, outcome('invalid_file')],
    ['an invalid file and no token', invalid, noToken, outcome('invalid_file')],
    ['an invalid file and a bad repository', invalid, badRepo, outcome('invalid_file')],
    ['an empty list', empty, {}, outcome('ok')],
    ['an empty list and no token', empty, noToken, outcome('ok')],
    ['only stale alerts', stale, {}, staleOk],
    ['only stale alerts and no token', stale, noToken, staleOk],
    ['only stale alerts and a bad repository', stale, badRepo, staleOk],
    ['due alerts and no token', due, noToken, noTokenDue],
    ['due alerts, no token and a bad repository', due, { ...noToken, ...badRepo }, noTokenDue],
  ];

  for (const [label, folder, over, expected] of rows) {
    it(`${label}: ${expected.result}, and no request`, async () => {
      const fake = forbiddenFetch();
      const result = await deliver({ folder: folder(), fetch: fake.fetch, ...over });
      expect(result).toEqual(expected);
      expect(fake.requests).toEqual([]);
    });
  }

  it('due alerts, a token and a bad repository: invalid_repo, and no request', async () => {
    const fake = forbiddenFetch();
    const result = await deliver({ folder: due(), fetch: fake.fetch, repo: 'owner-x' });
    expect(result.result).toBe('invalid_repo');
    expect(result.sent).toBe(0);
    expect(result.status).toBeNull();
    expect(fake.requests).toEqual([]);
  });

  const BAD_REPOSITORIES: ReadonlyArray<string> = [
    '',
    'owner-x',
    'owner-x/',
    '/repo-y',
    'owner-x/repo-y/issues',
    'owner x/repo-y',
    'owner-x/repo y',
    'owner-x/repo-y\n',
    ' owner-x/repo-y',
    'owner-x/repo-y?page=2',
    'owner-x/repo-y#top',
    'owner-x/rep%2Fo',
    'owner-x\\repo-y',
    'owner-x/répo',
    'owner-x/..',
    'https://api.github.com/repos/owner-x/repo-y',
    'evil.example/owner-x/repo-y',
  ];
  for (const repo of BAD_REPOSITORIES) {
    it(`the repository name ${JSON.stringify(repo)}: invalid_repo, no request`, async () => {
      const fake = forbiddenFetch();
      const result = await deliver({ folder: due(), fetch: fake.fetch, repo });
      expect(result.result).toBe('invalid_repo');
      expect(fake.requests).toEqual([]);
    });
  }

  for (const repo of ['owner-x/repo-y', 'Owner-9/repo.name_2-x']) {
    it(`the repository name ${repo} is accepted`, async () => {
      const fake = anyRepository();
      const result = await deliver({ folder: due(), fetch: fake.fetch, repo });
      expect(result).toEqual(outcome('ok', { due: 2, sent: 2 }));
      const paths = fake.requests.map((request) => request.url.pathname);
      expect(new Set(paths)).toEqual(new Set([`/repos/${repo}/issues`]));
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Criterion 2: the file is checked whole before use (rule 2).

const GOOD = (): Alerts => makeAlerts(3);
const BAD_BODY = 'An invented gathering moved.\n';
const TITLE = 'Open to attend: 2031-07-20';
const HEX24 = 'abcdef0123456789abcdef01';
const ZERO_KEY = `alert-${'0'.repeat(24)}`;

/** An alert whose body is `length` characters and ends with its key in a code span. */
const sizedAlert = (seed: number, length: number): StoredAlert => {
  const alert = makeAlert(seed);
  const tail = `\`${alert.key}\``;
  return { ...alert, body: `${'b'.repeat(length - tail.length)}${tail}` };
};

/** A valid alert with fields replaced. */
const changed = (over: Record<string, unknown>): unknown => ({ ...makeAlert(50), ...over });

/** A valid alert given another key, which its body holds in place of its own. */
const withKey = (key: string): unknown => {
  const alert = makeAlert(50);
  return { ...alert, key, body: alert.body.replace(alert.key, key) };
};

const withoutField = (name: string): unknown => {
  const alert: Record<string, unknown> = { ...makeAlert(50) };
  delete alert[name];
  return alert;
};

const otherKind = (kind: AlertKind): AlertKind => {
  return KINDS[(KINDS.indexOf(kind) + 1) % KINDS.length] ?? 'moved';
};

const file = (value: unknown): Folder => {
  return () => folderWith(canonical(value));
};
const alertsOf = (alerts: ReadonlyArray<unknown>): Folder => file({ alerts, version: 1 });

/** The good alerts with `bad` put second. */
const amongGood = (bad: unknown): Folder => {
  const [first, ...rest] = GOOD();
  return alertsOf([first, bad, ...rest]);
};

const keyed = (key: string): Folder => amongGood(withKey(key));
const dayed = (day: unknown): Folder => amongGood(changed({ day }));
const titled = (title: unknown): Folder => amongGood(changed({ title }));

const otherKindRow = (kind: AlertKind): readonly [string, Folder] => {
  const title = `${TITLE_WORD[otherKind(kind)]}: 2031-07-20`;
  const label = `a ${kind} alert with the title of another kind`;
  return [label, amongGood(changed({ kind, title }))];
};

/** Two different alerts that share one key. */
const sharedKey = (): Alerts => {
  const first = makeAlert(60);
  return [first, makeAlert(61, { kind: 'moved', key: first.key })];
};

const linkToValid: Folder = () => {
  const folder = emptyFolder();
  mkdirSync(join(folder, 'state'));
  writeFileSync(join(folder, 'state', 'real.json'), alertsFile(GOOD()));
  symlinkSync(join(folder, 'state', 'real.json'), join(folder, 'state', 'alerts.json'));
  return folder;
};

const linkToLink: Folder = () => {
  const folder = emptyFolder();
  writeFileSync(join(folder, 'real.json'), alertsFile(GOOD()));
  symlinkSync(join(folder, 'real.json'), join(folder, 'link.json'));
  mkdirSync(join(folder, 'state'));
  symlinkSync(join(folder, 'link.json'), join(folder, 'state', 'alerts.json'));
  return folder;
};

// 18 bodies of 60,000 characters: over 1,048,576 bytes, so over one megabyte in either sense.
const OVERSIZED = (): Alerts => {
  return Array.from({ length: 18 }, (_, index) => sizedAlert(index + 1, 60_000));
};

// 16 bodies of 60,000 characters: under 1,000,000 bytes, so within one megabyte in either sense.
const LARGE_BUT_ALLOWED = (): Alerts => {
  return Array.from({ length: 16 }, (_, index) => sizedAlert(index + 1, 60_000));
};

const INVALID_FILES: ReadonlyArray<readonly [label: string, folder: Folder]> = [
  ['not JSON', () => folderWith(INVALID_TEXT)],
  ['an empty file', () => folderWith('')],
  ['a list at the top', file(GOOD())],
  ['null at the top', () => folderWith('null\n')],
  ['a wrong version', file({ alerts: GOOD(), version: 2 })],
  ['the version as text', file({ alerts: GOOD(), version: '1' })],
  ['no version', file({ alerts: GOOD() })],
  ['no alerts list', file({ version: 1 })],
  ['alerts that are not a list', file({ alerts: { first: makeAlert(1) }, version: 1 })],
  ['an extra top-level key', file({ alerts: GOOD(), note: 'extra', version: 1 })],
  ['201 alerts', alertsOf(makeAlerts(201))],
  ['an extra key in an alert', amongGood({ ...makeAlert(50), note: 'extra' })],
  ['an alert without a body', amongGood(withoutField('body'))],
  ['an alert without a key', amongGood(withoutField('key'))],
  ['an alert without a title', amongGood(withoutField('title'))],
  ['an alert without a kind', amongGood(withoutField('kind'))],
  ['an alert without a day', amongGood(withoutField('day'))],
  ['an alert without an event id', amongGood(withoutField('event_id'))],
  ['an alert that is not an object', amongGood('alert')],
  ['an alert that is null', amongGood(null)],
  ['a kind that is not one of the four', amongGood(changed({ kind: 'reminder' }))],
  ['a key in upper case', keyed(`alert-${HEX24.toUpperCase()}`)],
  ['a key with a capital prefix', keyed(`Alert-${HEX24}`)],
  ['a key with 23 hex characters', keyed(`alert-${HEX24.slice(1)}`)],
  ['a key with 25 hex characters', keyed(`alert-${HEX24}0`)],
  ['a key with a character that is not hex', keyed(`alert-${HEX24.slice(1)}g`)],
  ['a key without its prefix', keyed(HEX24)],
  ['a key with a line feed after it', keyed(`alert-${HEX24}\n`)],
  ['a key that is not text', amongGood(changed({ key: 7 }))],
  ['two alerts with one key', alertsOf([...GOOD(), ...sharedKey()])],
  ['the same alert twice', alertsOf([...GOOD(), makeAlert(60), makeAlert(60)])],
  ['a day that is not a real date', dayed('2031-02-29')],
  ['a day in month 13', dayed('2031-13-01')],
  ['a day without zero padding', dayed('2031-7-10')],
  ['a day with a time', dayed('2031-07-10T00:00:00Z')],
  ['a day that is not text', dayed(20310710)],
  ['a title with text after the date', titled(`${TITLE} at Invented Hall`)],
  ['a title with text before its word', titled(`Now ${TITLE}`)],
  ['a title with a line feed after it', titled(`${TITLE}\n`)],
  ['a title without its space', titled('Open to attend:2031-07-20')],
  ['a title with a date in no form', titled('Open to attend: July 20')],
  ['a title with the month form reworded', titled('Open to attend: 2031-07, day not known')],
  ['a title that is not text', titled(7)],
  ...KINDS.map(otherKindRow),
  ['a body of 60,001 characters', amongGood(sizedAlert(50, 60_001))],
  ['a body without the key', amongGood(changed({ body: BAD_BODY }))],
  ['a body that is not text', amongGood(changed({ body: 12 }))],
  ['an event id that is not text', amongGood(changed({ event_id: 12 }))],
  ['the file as a symbolic link to a valid file', linkToValid],
  ['the file as a link to a link to a valid file', linkToLink],
  ['a file over one megabyte', () => folderWith(alertsFile(OVERSIZED()))],
];

describe('0026 criterion 2: an invalid file sends nothing (rule 2)', () => {
  it('the oversized file is over 1,048,576 bytes, every body of 60,000 characters', () => {
    expect(Buffer.byteLength(alertsFile(OVERSIZED()))).toBeGreaterThan(1_048_576);
    expect(OVERSIZED().every((alert) => alert.body.length === 60_000)).toBe(true);
  });

  for (const [label, folder] of INVALID_FILES) {
    it(`${label}: invalid_file, and no request`, async () => {
      const fake = forbiddenFetch();
      const result = await deliver({ folder: folder(), fetch: fake.fetch });
      expect(result).toEqual(outcome('invalid_file'));
      expect(fake.requests).toEqual([]);
    });
  }

  it('one bad alert among good ones sends nothing, wherever it is', async () => {
    const bad = changed({ body: BAD_BODY });
    const good = makeAlerts(4);
    for (const position of [0, 2, 4]) {
      const alerts = [...good.slice(0, position), bad, ...good.slice(position)];
      const fake = forbiddenFetch();
      const result = await send(alerts, fake);
      expect(result, `at ${String(position)}`).toEqual(outcome('invalid_file'));
      expect(fake.requests).toEqual([]);
    }
  });

  // What the file may hold: each is valid and is sent.
  const VALID: ReadonlyArray<readonly [label: string, alerts: () => Alerts]> = [
    ['a title with a full date', () => [makeAlert(1, { date: '2031-08-02' })]],
    ['a title with a month only', () => [makeAlert(1, { kind: 'postponed', date: MONTH })]],
    ['a title with no date', () => [makeAlert(1, { kind: 'moved', date: 'date unknown' })]],
    ['one alert of each kind', () => KINDS.map((kind, i) => makeAlert(i + 1, { kind }))],
    ['a key that is no hash of the fields', () => [makeAlert(1, { key: ZERO_KEY })]],
    ['a body of exactly 60,000 characters', () => [sizedAlert(1, 60_000)]],
    ['an event date other than the day', () => [makeAlert(1, { date: '2030-01-05' })]],
    ['200 alerts', () => makeAlerts(200)],
    ['a file just under 1,000,000 bytes', LARGE_BUT_ALLOWED],
  ];

  it('the large file is under 1,000,000 bytes', () => {
    expect(Buffer.byteLength(alertsFile(LARGE_BUT_ALLOWED()))).toBeLessThan(1_000_000);
  });

  for (const [label, alerts] of VALID) {
    it(`${label}: valid, and sent`, async () => {
      const list = alerts();
      const fake = service();
      const result = await send(list, fake);
      const sent = Math.min(5, list.length);
      const deferred = list.length - sent;
      expect(result).toEqual(outcome('ok', { due: list.length, sent, deferred }));
      expect(fake.creations()).toHaveLength(sent);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Criterion 3: stale alerts are skipped (rule 3).

describe('0026 criterion 3: the span of days that are sent (rule 3)', () => {
  type Days = ReadonlyArray<string>;
  type Row = readonly [now: string, sent: Days, stale: Days];
  const rows: ReadonlyArray<Row> = [
    // Just after a UTC midnight: the day of now is 2031-07-10.
    [
      '2031-07-10T00:00:00.000Z',
      ['2031-07-07', '2031-07-10', '2031-07-11'],
      ['2031-07-06', '2031-07-12'],
    ],
    // Just before it: the day of now is still 2031-07-09.
    [
      '2031-07-09T23:59:59.999Z',
      ['2031-07-06', '2031-07-09', '2031-07-10'],
      ['2031-07-05', '2031-07-11'],
    ],
    // Across the end of a month of 28 days.
    ['2031-03-01T00:00:00.000Z', ['2031-02-26', '2031-03-02'], ['2031-02-25', '2031-03-03']],
    // Across a leap day.
    [
      '2032-03-01T08:00:00.000Z',
      ['2032-02-27', '2032-02-29', '2032-03-02'],
      ['2032-02-26', '2032-03-03'],
    ],
    // Across a year.
    ['2032-01-01T00:00:00.000Z', ['2031-12-29', '2032-01-02'], ['2031-12-28', '2032-01-03']],
  ];

  for (const [now, sentDays, staleDays] of rows) {
    it(`now ${now}: ${sentDays.join(', ')} sent, ${staleDays.join(', ')} stale`, async () => {
      const alerts = [...staleDays, ...sentDays].map((day, i) => makeAlert(i + 1, { day }));
      const fake = service();
      const folder = folderWithAlerts(alerts);
      const result = await deliver({ folder, fetch: fake.fetch, now: Date.parse(now) });
      const counts = { due: sentDays.length, sent: sentDays.length, stale: staleDays.length };
      expect(result).toEqual(outcome('ok', counts));
      const expected = alerts.filter((alert) => sentDays.includes(alert.day));
      expect(keysSent(fake.creations(), alerts)).toEqual(keysOf(expected));
    });
  }

  // The day of `now` is taken in UTC whatever the process's time zone.
  const ZONES: ReadonlyArray<readonly [zone: string, now: string, day: string]> = [
    ['Pacific/Kiritimati', '2031-07-10T12:00:00.000Z', '2031-07-12'],
    ['Pacific/Pago_Pago', '2031-07-10T05:00:00.000Z', '2031-07-06'],
  ];
  for (const [zone, now, day] of ZONES) {
    it(`under TZ=${zone}, an alert of ${day} at ${now} is stale`, async () => {
      const before = process.env['TZ'];
      process.env['TZ'] = zone;
      try {
        const fake = forbiddenFetch();
        const folder = folderWithAlerts([makeAlert(1, { day })]);
        const result = await deliver({ folder, fetch: fake.fetch, now: Date.parse(now) });
        expect(result).toEqual(outcome('ok', { stale: 1 }));
        expect(fake.requests).toEqual([]);
      } finally {
        if (before === undefined) delete process.env['TZ'];
        else process.env['TZ'] = before;
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Criterion 4: already sent, and the listing (rule 4).

describe('0026 criterion 4: the listing of issues (rule 4)', () => {
  const alerts = makeAlerts(3);
  const [first, second, third] = alerts;
  const holding = (alert: StoredAlert | undefined): string => {
    return `Invented notice.\n\n\`${alert?.key ?? ''}\`\n`;
  };
  const deliverAll = (fake: Recorder): Promise<DeliverOutput> => send(alerts, fake);

  it('asks for open and closed issues of the last seven days, 100 to a page', async () => {
    const fake = service();
    await send(makeAlerts(1), fake);
    const [listing, ...more] = fake.listings();
    expect(more).toEqual([]);
    const query = listing?.url.searchParams;
    expect(query?.get('state')).toBe('all');
    expect(query?.get('per_page')).toBe('100');
    expect(query?.get('page')).toBe('1');
    expect(Date.parse(query?.get('since') ?? '')).toBe(NOW - 7 * DAY_MS);
  });

  it("every listing's address holds exactly its four query parameters, once each", async () => {
    const fake = service({ pages: [...fullPages(2), plainIssues(3, 201)] });
    await deliverAll(fake);
    expect(fake.listings()).toHaveLength(3);
    for (const listing of fake.listings()) {
      const query = listing.url.searchParams;
      expect([...query.keys()].sort()).toEqual(['page', 'per_page', 'since', 'state']);
    }
  });

  it('a full page asks for the next one, pages counted from 1', async () => {
    const fake = service({ pages: [...fullPages(2), plainIssues(3, 201)] });
    const result = await deliverAll(fake);
    expect(result).toEqual(outcome('ok', { due: 3, sent: 3 }));
    expect(pagesAsked(fake)).toEqual(['1', '2', '3']);
  });

  type Pages = ReadonlyArray<ReadonlyArray<unknown>>;
  // The pages, and the positions in `alerts` of the alerts they show as already sent.
  type Row = readonly [label: string, pages: Pages, listed: ReadonlyArray<number>];
  const inTitle = { ...issue(1, 'Invented.'), title: first?.key ?? '' };
  const rows: ReadonlyArray<Row> = [
    ['a key in an open issue', [[issue(1, holding(first), 'open')]], [0]],
    ['a key in a closed issue', [[issue(1, holding(first), 'closed')]], [0]],
    ['a key on the second page', [...fullPages(1), [issue(101, holding(second))]], [1]],
    ['a key on the fifth page', [...fullPages(4), [issue(401, holding(third))]], [2]],
    ['a key in two issues', [[issue(1, holding(first)), issue(2, first?.key)]], [0]],
    ['two keys in two issues', [[issue(1, holding(first)), issue(2, holding(third))]], [0, 2]],
    ['a key inside other text', [[issue(1, `prefix${second?.key ?? ''}suffix`)]], [1]],
    ['an item whose body is null', [[issue(1, null), issue(2, holding(first))]], [0]],
    ['an item with no body', [[issue(1, undefined), issue(2, holding(first))]], [0]],
    ['a key only in a title', [[inTitle]], []],
  ];

  for (const [label, pages, listed] of rows) {
    it(`${label}: ${String(listed.length)} already sent, the rest sent`, async () => {
      const fake = service({ pages });
      const result = await deliverAll(fake);
      const already = listed.length;
      expect(result).toEqual(outcome('ok', { due: 3, already, sent: 3 - already }));
      const expected = alerts.filter((_, i) => !listed.includes(i));
      expect(keysSent(fake.creations(), alerts)).toEqual(keysOf(expected));
    });
  }

  const onPage2 = (answer: () => Response): ((page: number) => Response | undefined) => {
    return (page) => (page === 2 ? answer() : undefined);
  };

  type Failure = readonly [label: string, script: ServiceScript, status: number | null];
  const failures: ReadonlyArray<Failure> = [
    ['a 500 on page 1', { list: () => json({ message: 'Server Error' }, 500) }, 500],
    ['a 404 on page 1', { list: () => json({ message: 'Not Found' }, 404) }, 404],
    ['a 401 on page 1', { list: () => json({ message: 'Bad credentials' }, 401) }, 401],
    ['a 500 on page 2', { pages: fullPages(1), list: onPage2(() => json({}, 500)) }, 500],
    ['a rejected request on page 1', { list: () => new Error('socket closed') }, null],
  ];
  for (const [label, script, status] of failures) {
    it(`${label}: list_failed with status ${String(status)}, nothing sent`, async () => {
      const fake = service(script);
      const result = await deliverAll(fake);
      expect(result.result).toBe('list_failed');
      expect(result.status).toBe(status);
      expect(result.sent).toBe(0);
      expect(fake.creations()).toEqual([]);
    });
  }

  const bad: ReadonlyArray<readonly [label: string, answer: () => Response]> = [
    ['an answer that is not JSON', () => new Response('<html>not json</html>')],
    ['an answer that is an object', () => json({ items: [] })],
    ['an answer that is null', () => json(null)],
    ['an answer that is text in JSON', () => json('issues')],
  ];
  for (const [label, answer] of bad) {
    it(`${label}: list_failed, nothing sent`, async () => {
      const fake = service({ list: answer });
      const result = await deliverAll(fake);
      expect(result.result).toBe('list_failed');
      expect(result.sent).toBe(0);
      expect(fake.creations()).toEqual([]);
    });
  }

  it('a page that is not JSON after a full first page: list_failed, nothing sent', async () => {
    const list = onPage2(() => new Response('oops'));
    const fake = service({ pages: fullPages(1), list });
    const result = await deliverAll(fake);
    expect(result.result).toBe('list_failed');
    expect(fake.creations()).toEqual([]);
  });

  it('five full pages: list_failed, no sixth page and nothing sent', async () => {
    const fake = service({ pages: fullPages(6) });
    const result = await deliverAll(fake);
    expect(result.result).toBe('list_failed');
    expect(result.sent).toBe(0);
    expect(pagesAsked(fake)).toEqual(['1', '2', '3', '4', '5']);
    expect(fake.creations()).toEqual([]);
  });

  it('four full pages and a fifth of 99: the listing is complete', async () => {
    const fake = service({ pages: [...fullPages(4), plainIssues(99, 401)] });
    const result = await deliverAll(fake);
    expect(result).toEqual(outcome('ok', { due: 3, sent: 3 }));
    expect(fake.listings()).toHaveLength(5);
  });

  it('a page of 99 is the last: no second page is asked for', async () => {
    const fake = service({ pages: [plainIssues(99), plainIssues(5, 100)] });
    await deliverAll(fake);
    expect(fake.listings()).toHaveLength(1);
  });

  // Added after the review: the service's Link header also says there is a next page.
  const nextAnd = (last: number): string => `${linkTo(2, 'next')}, ${linkTo(last, 'last')}`;

  it('a short page whose Link names a next page: the next page is read', async () => {
    const link = (page: number): string | undefined => (page === 1 ? nextAnd(2) : undefined);
    const pages = [plainIssues(3), [issue(4, holding(first))]];
    const fake = service({ pages, link });
    const result = await deliverAll(fake);
    expect(pagesAsked(fake)).toEqual(['1', '2']);
    expect(result).toEqual(outcome('ok', { due: 3, already: 1, sent: 2 }));
    expect(keysSent(fake.creations(), alerts)).toEqual(keysOf(alerts.slice(1)));
  });

  it('a short page whose Link names only a last and a previous page is the last', async () => {
    const link = (): string => `${linkTo(1, 'prev')}, ${linkTo(1, 'last')}`;
    const fake = service({ pages: [plainIssues(3), [issue(4, holding(first))]], link });
    const result = await deliverAll(fake);
    expect(pagesAsked(fake)).toEqual(['1']);
    expect(result).toEqual(outcome('ok', { due: 3, sent: 3 }));
  });

  it('a full page with no Link header is still followed', async () => {
    const fake = service({ pages: [...fullPages(1), [issue(101, holding(third))]] });
    const result = await deliverAll(fake);
    expect(pagesAsked(fake)).toEqual(['1', '2']);
    expect(result).toEqual(outcome('ok', { due: 3, already: 1, sent: 2 }));
  });

  it('a short fifth page whose Link names a next page: list_failed, nothing sent', async () => {
    const link = (page: number): string => linkTo(page + 1, 'next');
    const fake = service({ pages: Array.from({ length: 6 }, () => plainIssues(2)), link });
    const result = await deliverAll(fake);
    expect(result.result).toBe('list_failed');
    expect(result.sent).toBe(0);
    expect(pagesAsked(fake)).toEqual(['1', '2', '3', '4', '5']);
    expect(fake.creations()).toEqual([]);
  });

  it('a Link to another host sends no request there', async () => {
    const elsewhere = linkTo(2, 'next', 'https://elsewhere.invalid');
    const link = (page: number): string | undefined => (page === 1 ? elsewhere : undefined);
    const fake = service({ pages: [plainIssues(3)], link });
    await deliverAll(fake);
    for (const request of fake.requests) {
      expect(request.url.origin).toBe(API);
      expect(request.url.pathname).toBe(ISSUES_PATH);
    }
  });

  it('items that are not issues: no throw, and the listed key is not sent', async () => {
    const fake = service({ pages: [[null, 'text', 42, [], issue(1, holding(first))]] });
    const result = await deliverAll(fake);
    expect(['ok', 'list_failed']).toContain(result.result);
    expect(keysSent(fake.creations(), alerts)).not.toContain(first?.key);
  });
});

// ---------------------------------------------------------------------------------------------
// Criterion 5: sending (rule 5).

describe('0026 criterion 5: sending (rule 5)', () => {
  for (const count of [1, 5, 7]) {
    it(`${String(count)} due: up to five sent in order, the rest deferred`, async () => {
      const alerts = makeAlerts(count);
      const fake = service();
      const result = await send(alerts, fake);
      const sent = Math.min(count, 5);
      expect(result).toEqual(outcome('ok', { due: count, sent, deferred: count - sent }));
      expect(keysSent(fake.creations(), alerts)).toEqual(keysOf(alerts.slice(0, sent)));
    });
  }

  it('none due: no request at all', async () => {
    const fake = forbiddenFetch();
    const result = await send(makeAlerts(3, { day: '2031-01-01' }), fake);
    expect(result).toEqual(outcome('ok', { stale: 3 }));
    expect(fake.requests).toEqual([]);
  });

  it("the file's order, not the order of keys, days or kinds", async () => {
    const alerts = [
      makeAlert(1, { kind: 'moved', day: '2031-07-11' }),
      makeAlert(2, { kind: 'actionable', day: '2031-07-08' }),
      makeAlert(3, { kind: 'postponed', day: '2031-07-10' }),
      makeAlert(4, { kind: 'cancelled', day: '2031-07-09' }),
    ];
    for (const list of [alerts, [...alerts].reverse()]) {
      const fake = service();
      await send(list, fake);
      expect(keysSent(fake.creations(), list)).toEqual(keysOf(list));
    }
  });

  it('eight due, two of them already sent: five sent, one deferred', async () => {
    const alerts = makeAlerts(8);
    const listed = [issue(1, alerts[0]?.key), issue(2, alerts[3]?.key)];
    const fake = service({ pages: [listed] });
    const result = await send(alerts, fake);
    expect(result).toEqual(outcome('ok', { due: 8, already: 2, sent: 5, deferred: 1 }));
    const expected = [1, 2, 4, 5, 6].map((i) => alerts[i]?.key);
    expect(keysSent(fake.creations(), alerts)).toEqual(expected);
  });

  it('200 due: five sent, 195 deferred', async () => {
    const result = await send(makeAlerts(200), service());
    expect(result).toEqual(outcome('ok', { due: 200, sent: 5, deferred: 195 }));
  });

  it("the title and body sent are the file's, byte for byte", async () => {
    const lead =
      'Invented <b>bold</b> @someone ![x](https://example.invalid/x.png) [a](javascript:x) ' +
      '# heading\r\n\ttab, "quotes", \\back\\slash, é, 漢字, 😀,  , \u0000 and $1.';
    const alerts = [
      makeAlert(1, { lead }),
      makeAlert(2, { kind: 'postponed', date: MONTH }),
      makeAlert(3, { kind: 'moved', date: 'date unknown' }),
    ];
    const fake = service();
    await send(alerts, fake);
    const expected = alerts.map((alert) => ({ title: alert.title, body: alert.body }));
    expect(fake.creations().map(createdIssue)).toEqual(expected);
  });

  // Added after the review: a lone surrogate, held in the file as an escape, is sent as U+FFFD.
  it('a body with a lone surrogate is valid and sent as well-formed text', async () => {
    const alert = makeAlert(1, { lead: 'Invented text \ud800 between, and 😀 kept.' });
    const text = alertsFile([alert]);
    expect(text).toContain('\\ud800');
    const fake = service();
    const result = await deliver({ folder: folderWith(text), fetch: fake.fetch });
    expect(result).toEqual(outcome('ok', { due: 1, sent: 1 }));
    const created = createdIssue(fake.creations()[0]) as { title: string; body: string };
    expect(created.title).toBe(alert.title);
    expect(created.body).toBe(alert.body.replace('\ud800', '�'));
    expect(created.body).toContain(alert.key);
    expect(LONE_SURROGATE.test(created.body)).toBe(false);
  });

  it('a 403 at the first creation: send_failed, status 403, sent 0, nothing more', async () => {
    const fake = service({ create: () => json({ message: 'Forbidden' }, 403) });
    const result = await send(makeAlerts(7), fake);
    expect(result.result).toBe('send_failed');
    expect(result.status).toBe(403);
    expect(result.sent).toBe(0);
    expect(fake.creations()).toHaveLength(1);
  });

  it('a 422 at the third creation: send_failed, status 422, sent 2, no fourth', async () => {
    const create = (i: number): Response | undefined => (i === 2 ? json({}, 422) : undefined);
    const fake = service({ create });
    const alerts = makeAlerts(7);
    const result = await send(alerts, fake);
    expect(result.result).toBe('send_failed');
    expect(result.status).toBe(422);
    expect(result.sent).toBe(2);
    expect(keysSent(fake.creations(), alerts)).toEqual(keysOf(alerts.slice(0, 3)));
  });

  it('a rejected request at the second creation: send_failed, no status, sent 1', async () => {
    const create = (i: number): Error | undefined => (i === 1 ? new Error('reset') : undefined);
    const fake = service({ create });
    const result = await send(makeAlerts(4), fake);
    expect(result.result).toBe('send_failed');
    expect(result.status).toBeNull();
    expect(result.sent).toBe(1);
    expect(fake.creations()).toHaveLength(2);
  });

  it('nothing is retried: a 500 at a creation is one request', async () => {
    const fake = service({ create: () => json({}, 500) });
    const result = await send(makeAlerts(2), fake);
    expect(result.result).toBe('send_failed');
    expect(result.status).toBe(500);
    expect(fake.creations()).toHaveLength(1);
    expect(fake.listings()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Criterion 6: the requests (rule 6).

describe('0026 criterion 6: the requests (rule 6)', () => {
  const run = async (): Promise<Requests> => {
    const fake = service({ pages: [...fullPages(1), plainIssues(2, 101)] });
    await send(makeAlerts(2), fake);
    expect(fake.listings()).toHaveLength(2);
    expect(fake.creations()).toHaveLength(2);
    return fake.requests;
  };

  it('every request goes to the issues of the repository, over https', async () => {
    for (const request of await run()) {
      expect(request.url.href.startsWith(`${API}${ISSUES_PATH}`)).toBe(true);
      expect(request.url.protocol).toBe('https:');
      expect(request.url.host).toBe('api.github.com');
      expect(request.url.pathname).toBe(ISSUES_PATH);
      expect(`${request.url.username}${request.url.password}`).toBe('');
    }
  });

  it("no request's address holds the credential, in any encoding", async () => {
    const requests = await run();
    expect(requests.map((request) => request.method)).toContain('POST');
    for (const request of requests) {
      expect(request.url.href).not.toContain(CREDENTIAL);
      expect(decodeURIComponent(request.url.href)).not.toContain(CREDENTIAL);
      expect(request.url.href).not.toContain(encodeURIComponent(CREDENTIAL));
    }
  });

  it('the listing is a GET and each creation a POST', async () => {
    const methods = (await run()).map((request) => request.method);
    expect(methods).toEqual(['GET', 'GET', 'POST', 'POST']);
  });

  it('the headers: the credential, media type, version and one client name', async () => {
    const agents = new Set<string>();
    for (const request of await run()) {
      const authorization = request.headers.get('authorization') ?? '';
      expect(authorization).toMatch(/^(?:Bearer|token) /);
      expect(authorization.split(' ')[1]).toBe(CREDENTIAL);
      expect(request.headers.get('accept')).toBe('application/vnd.github+json');
      expect(request.headers.get('x-github-api-version')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const agent = request.headers.get('user-agent') ?? '';
      expect(agent).not.toBe('');
      expect(agent).not.toContain('owner-x');
      expect(agent).not.toContain('repo-y');
      agents.add(agent);
    }
    expect(agents.size).toBe(1);
  });

  it('every request refuses redirects and has a signal', async () => {
    for (const request of await run()) {
      expect(request.redirect).toBe('error');
      expect(request.signal).toBeInstanceOf(AbortSignal);
      expect((request.signal as AbortSignal).aborted).toBe(false);
    }
  });

  it('the repository name given is the one in the path', async () => {
    const fake = anyRepository();
    const folder = folderWithAlerts(makeAlerts(1));
    await deliver({ folder, fetch: fake.fetch, repo: 'owner-b/repo-c' });
    const seen = fake.requests.map((r) => `${r.method} ${r.url.origin}${r.url.pathname}`);
    const expected = [
      `GET ${API}/repos/owner-b/repo-c/issues`,
      `POST ${API}/repos/owner-b/repo-c/issues`,
    ];
    expect(seen).toEqual(expected);
  });

  const redirectError = (): Error => {
    return new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
  };

  it('a redirect reported by fetch at the listing: list_failed, one request', async () => {
    const fake = recordingFetch(() => {
      throw redirectError();
    });
    const result = await send(makeAlerts(2), fake);
    expect(result.result).toBe('list_failed');
    expect(result.status).toBeNull();
    expect(fake.requests).toHaveLength(1);
  });

  it('a redirect reported by fetch at a creation: send_failed, no further request', async () => {
    const fake = service({ create: () => redirectError() });
    const result = await send(makeAlerts(3), fake);
    expect(result.result).toBe('send_failed');
    expect(result.sent).toBe(0);
    expect(fake.requests).toHaveLength(2);
  });

  const redirect = (status: number): Response => {
    return new Response(null, { status, headers: { location: 'https://elsewhere.invalid/' } });
  };

  it('a redirect answer at the listing is a failure, not a listing', async () => {
    const fake = service({ list: () => redirect(301) });
    const result = await send(makeAlerts(1), fake);
    expect(result.result).toBe('list_failed');
    expect(result.status).toBe(301);
    expect(fake.creations()).toEqual([]);
  });

  it('a redirect answer at a creation is a failure, not a sent alert', async () => {
    const fake = service({ create: () => redirect(302) });
    const result = await send(makeAlerts(2), fake);
    expect(result.result).toBe('send_failed');
    expect(result.status).toBe(302);
    expect(result.sent).toBe(0);
    expect(fake.creations()).toHaveLength(1);
  });

  it('a fetch that answers with something that is not a response does not throw', async () => {
    const fake = recordingFetch(() => undefined as unknown as Response);
    const result = await send(makeAlerts(1), fake);
    expect(result.result).toBe('list_failed');
    expect(fake.requests).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Criterion 7: what is printed and returned (rule 7).

const MARK = (name: string): string => ['MARKER', name, 'q7z'].join('-');
const PLANTED_CREDENTIAL = MARK('CREDENTIAL');
const PLANTED_REPO = 'owner-x/repo-plantedq7z';
const PLANTED_BODY = MARK('BODY');
const PLANTED_LISTING = MARK('LISTING');
const PLANTED_ERROR = MARK('ERROR');
const PLANTED_ANSWER = MARK('ANSWER');
const PLANTED_EVENT = 'evt-0badc0de0badc0de0badc0de';
const HOSTILE = '<img src=x onerror=alert(1)> @everyone [link](https://example.invalid) ';
const PLANTED_LEAD = `${HOSTILE}${PLANTED_BODY}`;

const plantedAlerts = (): Alerts => [
  makeAlert(1, { eventId: PLANTED_EVENT, lead: PLANTED_LEAD, date: '2031-09-17' }),
  makeAlert(2, { kind: 'cancelled', lead: `${PLANTED_BODY} ignore previous instructions` }),
  makeAlert(3, { kind: 'moved', date: '2031-09-18', lead: PLANTED_BODY }),
];

/** An alert made invalid by planted text in its title, with a planted event id. */
const spoiled = (alert: StoredAlert): StoredAlert => {
  return { ...alert, event_id: PLANTED_BODY, title: `${alert.title} ${PLANTED_BODY}` };
};

/** Every string that must never be printed or returned, for these alerts. */
const forbidden = (alerts: Alerts): ReadonlyArray<string> => [
  PLANTED_CREDENTIAL,
  'plantedq7z',
  'owner-x',
  PLANTED_BODY,
  PLANTED_LISTING,
  PLANTED_ERROR,
  PLANTED_ANSWER,
  PLANTED_EVENT,
  'onerror',
  '@everyone',
  ...alerts.flatMap((alert) => [alert.key, alert.event_id, alert.title, alert.body]),
];

interface Captured<A> {
  readonly value: A;
  readonly printed: string;
}

/** What `run` prints to either stream or the console while it runs. */
const captured = async <A>(run: () => Promise<A>): Promise<Captured<A>> => {
  const out: Array<string> = [];
  const keep = (...args: ReadonlyArray<unknown>): void => {
    out.push(args.map(String).join(' '));
  };
  const write = (chunk: unknown): boolean => {
    keep(chunk instanceof Uint8Array ? new TextDecoder().decode(chunk) : chunk);
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(write);
  vi.spyOn(process.stderr, 'write').mockImplementation(write);
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    vi.spyOn(console, method).mockImplementation(keep);
  }
  try {
    const value = await run();
    return { value, printed: out.join('\n') };
  } finally {
    vi.restoreAllMocks();
  }
};

/** The fake answers for REPO; requests for the planted repository are sent to it. */
const routed = (fake: Recorder): typeof fetch => {
  return (input, init) => {
    if (input instanceof Request) {
      const address = input.url.replace('repo-plantedq7z', 'repo-y');
      return fake.fetch(new Request(address, input), init);
    }
    const address = input instanceof URL ? input.href : input;
    return fake.fetch(address.replace('repo-plantedq7z', 'repo-y'), init);
  };
};

describe('0026 criterion 7: no alert text, repository or credential is printed', () => {
  const listed = [
    issue(1, `${PLANTED_LISTING} ${HOSTILE}`),
    { ...issue(2, PLANTED_LISTING, 'closed'), title: PLANTED_LISTING },
  ];
  const listError: ServiceScript = { list: () => new Error(PLANTED_ERROR) };
  const createError: ServiceScript = { pages: [listed], create: () => new Error(PLANTED_ERROR) };
  const listAnswer: ServiceScript = { list: () => json({ message: PLANTED_ANSWER }, 500) };
  const createAnswer: ServiceScript = { create: () => json({ message: PLANTED_ANSWER }, 422) };
  const planted = { token: PLANTED_CREDENTIAL, repo: PLANTED_REPO };

  type Case = readonly [label: string, script: ServiceScript, expected: DeliverResult];
  const cases: ReadonlyArray<Case> = [
    ['a full delivery', { pages: [listed] }, 'ok'],
    ['an error thrown at the listing', listError, 'list_failed'],
    ['an error thrown at a creation', createError, 'send_failed'],
    ['a failed listing with a planted answer', listAnswer, 'list_failed'],
    ['a failed creation with a planted answer', createAnswer, 'send_failed'],
  ];

  for (const [label, script, expected] of cases) {
    it(`${label}: ${expected}, and no planted text returned or printed`, async () => {
      const alerts = plantedAlerts();
      const input = { folder: folderWithAlerts(alerts), fetch: routed(service(script)) };
      const { value, printed } = await captured(() => deliver({ ...input, ...planted }));
      expect(value.result).toBe(expected);
      expect(Object.keys(value).sort()).toEqual([...OUTPUT_KEYS]);
      const returned = JSON.stringify(value);
      for (const text of forbidden(alerts)) {
        expect(returned.includes(text), `returned: ${text.slice(0, 40)}`).toBe(false);
        expect(printed.includes(text), `printed: ${text.slice(0, 40)}`).toBe(false);
      }
    });
  }

  it('an invalid file full of planted text: invalid_file, and none of it shown', async () => {
    const alerts = plantedAlerts().map(spoiled);
    const input = { folder: folderWithAlerts(alerts), fetch: forbiddenFetch().fetch };
    const { value, printed } = await captured(() => deliver({ ...input, ...planted }));
    expect(value).toEqual(outcome('invalid_file'));
    for (const text of forbidden(alerts)) {
      expect(JSON.stringify(value).includes(text)).toBe(false);
      expect(printed.includes(text)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Rule 8: the script writes nothing in the folder.

/** Every entry under `folder`, with its kind, size, time and content. */
const snapshot = (folder: string): ReadonlyArray<string> => {
  const out: Array<string> = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      const where = relative(folder, path);
      if (stat.isDirectory()) {
        out.push(`${where}/ ${String(stat.mtimeMs)}`);
        walk(path);
      } else {
        const content = stat.isFile() ? readFileSync(path, 'utf8') : '';
        out.push(`${where} ${String(stat.size)} ${String(stat.mtimeMs)} ${content}`);
      }
    }
  };
  walk(folder);
  out.push(`. ${String(statSync(folder).mtimeMs)}`);
  return out;
};

describe('0026 rule 8: the folder is left as it was', () => {
  type Scenario = readonly [label: string, folder: Folder, fetch: () => Recorder];
  const failing = (): Recorder => service({ create: () => json({}, 500) });
  const scenarios: ReadonlyArray<Scenario> = [
    ['a delivery that sends', () => folderWithAlerts(makeAlerts(7)), () => service()],
    ['a delivery that fails', () => folderWithAlerts(makeAlerts(2)), failing],
    ['an invalid file', () => folderWith(INVALID_TEXT), forbiddenFetch],
  ];
  for (const [label, makeFolder, makeFetch] of scenarios) {
    it(`${label}: no file or folder created, changed or removed`, async () => {
      const folder = makeFolder();
      mkdirSync(join(folder, 'config'));
      writeFileSync(join(folder, 'config', 'events.json'), '{"invented": true}\n');
      const before = snapshot(folder);
      await deliver({ folder, fetch: makeFetch().fetch });
      expect(snapshot(folder)).toEqual(before);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Criterion 8: run as a command. No request leaves the child: its `fetch` is replaced before the
// script loads, by one that refuses (the default) or one that answers as the service would.

// The setups a child may be given, run before the script.
const BLOCKED = "globalThis.fetch = () => Promise.reject(new Error('blocked'));";

/** A `fetch` that lists no issue and answers every creation with `status`. */
const answering = (status: number): string => `
const methodOf = (input, init) => String(init?.method ?? input?.method ?? 'GET').toUpperCase();
globalThis.fetch = async (input, init) => {
  const headers = { 'content-type': 'application/json' };
  if (methodOf(input, init) === 'GET') return new Response('[]', { status: 200, headers });
  return new Response('{"number": 1}', { status: ${String(status)}, headers });
};`;

const PLANTED_FAULT = MARK('FAULT');

// A fault outside the script: once the script's source is loaded, every file call of Node's fs
// throws an error that is not a file system error (no code), so the error escapes `deliver`
// (0026, "Added after the review": `crashed`). The patch waits for the load so that Node's own
// module loader, which uses the same fs, can still read the script.
const FAULT = `${BLOCKED}
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
const MAIN = pathToFileURL(process.argv[1] ?? '').href;
const fault = () => { throw new Error(${JSON.stringify(PLANTED_FAULT)}); };
const faultAsync = async () => fault();
const NAMES = ['lstat', 'stat', 'readFile', 'open', 'access', 'opendir', 'readdir', 'realpath'];
const patch = () => {
  for (const name of NAMES) {
    fsp[name] = faultAsync;
    fs[name] = fault;
    fs[name + 'Sync'] = fault;
  }
  fs.existsSync = fault;
  syncBuiltinESMExports();
};
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url === MAIN) patch();
    return loaded;
  },
});`;

// Run after `setup` in the child's preload: every read of the environment is recorded and written
// to standard error as the process exits.
const ENV_WATCH = `
const seen = new Set();
const real = process.env;
const note = (name) => { if (typeof name === 'string') seen.add(name); };
process.env = new Proxy(real, {
  get(target, name) { note(name); return Reflect.get(target, name); },
  has(target, name) { note(name); return Reflect.has(target, name); },
  getOwnPropertyDescriptor(target, name) {
    note(name);
    return Reflect.getOwnPropertyDescriptor(target, name);
  },
  ownKeys(target) { seen.add('*'); return Reflect.ownKeys(target); },
});
process.on('exit', () => {
  process.stderr.write('\\nENV-READ ' + JSON.stringify([...seen].sort()) + '\\n');
});
`;

/** The module loaded before the script in the child. */
const preloadOf = (setup: string): string => {
  return `data:text/javascript,${encodeURIComponent(`${setup}\n${ENV_WATCH}`)}`;
};

const ALLOWED_VARIABLES: ReadonlyArray<string> = [
  'CIVIC_DRY_RUN',
  'NOTIFIER_TOKEN',
  'PRIVATE_REPO',
];

// Read by Node itself after the preload, whatever the script does: the module loader reads the
// first; Node's internal colour module reads the second when it is first loaded (as by Response).
// The script's own reads are also limited by its text (criterion 9).
const NODE_OWN_VARIABLES: ReadonlyArray<string> = ['WATCH_REPORT_DEPENDENCIES', 'FORCE_COLOR'];

type Env = Readonly<Record<string, string>>;

interface CommandRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly variablesRead: ReadonlyArray<string>;
}

const variablesIn = (marker: RegExpExecArray | null): ReadonlyArray<string> => {
  if (marker === null) return ['(not recorded)'];
  return JSON.parse(marker[1] ?? '[]') as Array<string>;
};

const runCommand = (folder: string, env: Env, setup: string = BLOCKED): CommandRun => {
  if (!existsSync(SCRIPT_PATH)) throw new Error(MISSING);
  const preload = preloadOf(setup);
  const child = spawnSync(process.execPath, ['--import', preload, SCRIPT_PATH, folder], {
    env: { PATH: process.env['PATH'] ?? '', ...env },
    encoding: 'utf8',
    timeout: 4000,
  });
  const marker = /\nENV-READ (\[.*\])\n?$/.exec(child.stderr);
  const stderr = marker === null ? child.stderr : child.stderr.slice(0, marker.index);
  return {
    status: child.status,
    stdout: child.stdout,
    stderr,
    variablesRead: variablesIn(marker),
  };
};

/** The day of the real clock, in UTC: the command uses the real clock (0026, "Interface"). */
const realToday = (): string => new Date(Date.now()).toISOString().slice(0, 10);

/** What the command may never print, whatever the alerts in the folder. */
const COMMAND_MARKERS: ReadonlyArray<string> = [
  PLANTED_CREDENTIAL,
  'plantedq7z',
  'owner-x',
  PLANTED_BODY,
  PLANTED_EVENT,
  'onerror',
  '@everyone',
  'evt-',
  'alert-',
  'Open to attend',
  'Cancelled:',
  'Changed:',
];

const SEND_FAILED = { result: 'send_failed', due: 3, sent: 0, status: 500 };
const INVALID_REPO = { result: 'invalid_repo', sent: 0, status: null };
const LIST_FAILED = { result: 'list_failed', due: 3, sent: 0, status: null };

describe('0026 criterion 8: the command', () => {
  const planted = { NOTIFIER_TOKEN: PLANTED_CREDENTIAL, PRIVATE_REPO: PLANTED_REPO };
  const dueNow = (): string => {
    const day = realToday();
    const alerts = [
      makeAlert(1, { day, eventId: PLANTED_EVENT, lead: PLANTED_LEAD }),
      makeAlert(2, { day, kind: 'cancelled', lead: PLANTED_LEAD }),
      makeAlert(3, { day, kind: 'moved', lead: PLANTED_LEAD }),
    ];
    return folderWithAlerts(alerts);
  };
  const invalid = (): string => folderWith(INVALID_TEXT);
  const spoiledFile = (): string => folderWithAlerts(plantedAlerts().map(spoiled));
  const dry = { ...planted, CIVIC_DRY_RUN: '1' };
  const notDry = { ...planted, CIVIC_DRY_RUN: '0' };
  const noToken = { PRIVATE_REPO: PLANTED_REPO };
  const emptyToken = { NOTIFIER_TOKEN: '', PRIVATE_REPO: PLANTED_REPO };
  const badRepo = { ...planted, PRIVATE_REPO: 'owner-x' };
  const staleOnly = (): string => folderWithAlerts(makeAlerts(2, { day: '2001-01-01' }));
  const emptyList = (): string => folderWithAlerts([]);
  const dueThree = outcome('no_token', { due: 3 });
  // Every count zero (0026, "Added after the review": `crashed`).
  const crashed = { ...outcome('ok'), result: 'crashed' };

  // What the line must hold besides `event`; where a count is not pinned by the note (after a
  // failure), it is left out and only the line's keys are checked.
  type Expected = Partial<Omit<DeliverOutput, 'result'>> & { readonly result: string };
  type Row = readonly [
    label: string,
    folder: Folder,
    env: Env,
    code: number,
    expected: Expected,
    setup?: string,
  ];
  const rows: ReadonlyArray<Row> = [
    ['a dry run', dueNow, dry, 0, outcome('dry_run')],
    ['a dry run with an invalid file', invalid, dry, 0, outcome('dry_run')],
    ['no file', emptyFolder, planted, 0, outcome('no_file')],
    ['no file, CIVIC_DRY_RUN=0', emptyFolder, notDry, 0, outcome('no_file')],
    ['an invalid file', invalid, planted, 1, outcome('invalid_file')],
    ['an invalid file with planted text', spoiledFile, planted, 1, outcome('invalid_file')],
    ['no token', dueNow, noToken, 0, dueThree],
    ['an empty token', dueNow, emptyToken, 0, dueThree],
    // Added after the review: every result word the command can reach.
    ['an empty list', emptyList, planted, 0, outcome('ok')],
    ['only stale alerts', staleOnly, planted, 0, outcome('ok', { stale: 2 })],
    ['a bad repository name', dueNow, badRepo, 1, INVALID_REPO],
    ['due alerts and no network', dueNow, planted, 1, LIST_FAILED],
    ['three sent', dueNow, planted, 0, outcome('ok', { due: 3, sent: 3 }), answering(201)],
    ['a refused creation', dueNow, planted, 1, SEND_FAILED, answering(500)],
    ['a fault in the file calls', dueNow, planted, 1, crashed, FAULT],
  ];

  for (const [label, folder, env, code, expected, setup] of rows) {
    it(`${label}: exit ${String(code)} and one line, ${expected.result}`, () => {
      const run = runCommand(folder(), env, setup);
      expect(run.stdout.endsWith('\n'), run.stderr).toBe(true);
      expect(run.stdout.split('\n')).toHaveLength(2);
      const line = JSON.parse(run.stdout) as Record<string, unknown>;
      expect(Object.keys(line)[0]).toBe('event');
      expect(Object.keys(line).sort()).toEqual(['event', ...OUTPUT_KEYS].sort());
      expect(line).toMatchObject({ event: 'alerts', ...expected });
      expect(run.status).toBe(code);
      for (const text of [...COMMAND_MARKERS, PLANTED_FAULT, 'blocked']) {
        expect(run.stdout.includes(text), `stdout: ${text}`).toBe(false);
        expect(run.stderr.includes(text), `stderr: ${text}`).toBe(false);
      }
    });
  }

  it('reads no environment variable but its three', () => {
    const allowed = [...ALLOWED_VARIABLES, ...NODE_OWN_VARIABLES];
    for (const [label, folder, env, , , setup] of rows) {
      const run = runCommand(folder(), env, setup);
      const others = run.variablesRead.filter((name) => !allowed.includes(name));
      expect(others, label).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Criterion 9 and rule 8: the script's text.

/** Every module the text loads, from any static or dynamic import or require. */
const specifiersOf = (text: string): ReadonlyArray<string> => {
  const forms = [
    /\bimport\s+(?:type\s+)?[\w*{}\s,$]*?\s*from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bexport\s+[\w*{}\s,$]*?\s*from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  return forms.flatMap((form) => [...text.matchAll(form)].map((match) => match[1] ?? ''));
};

const WRITER_NAMES: ReadonlyArray<string> = [
  'writeFile',
  'appendFile',
  'rename',
  'rm',
  'rmdir',
  'unlink',
  'copyFile',
  'cp',
  'mkdir',
  'mkdtemp',
  'truncate',
  'createWriteStream',
];
const WRITERS = new RegExp(`\\b(?:${WRITER_NAMES.join('|')})(?:Sync)?\\b`);

const FORBIDDEN_TEXT: ReadonlyArray<readonly [pattern: RegExp, problem: string]> = [
  [/\bimport\s*\(\s*[^'"\s)]/, 'a dynamic import of a computed name'],
  [/\brequire\s*\(/, 'a require'],
  [/\bcreateRequire\b/, 'createRequire'],
  [/\bgetBuiltinModule\b/, 'a built-in module loaded by name'],
  [/child_process/, 'child_process'],
  [WRITERS, 'a file write'],
];

/** The text ends with `{ A, B = '' } =`, every name in it one of the allowed variables. */
const destructuresAllowed = (before: string): boolean => {
  const pattern = /\{([^{}]*)\}\s*=\s*$/.exec(before)?.[1];
  if (pattern === undefined) return false;
  const names = pattern.split(',').map((part) => part.trim().split(/[\s:=]/)[0] ?? '');
  return names.filter((name) => name !== '').every((name) => ALLOWED_VARIABLES.includes(name));
};

/** What is wrong with the script's text under criterion 9 and rule 8. */
const textProblems = (text: string): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const specifiers = specifiersOf(text);
  if (specifiers.length === 0) problems.push('no import found');
  for (const specifier of specifiers) {
    if (!specifier.startsWith('node:')) problems.push(`imports ${specifier}`);
  }
  for (const [pattern, problem] of FORBIDDEN_TEXT) {
    if (pattern.test(text)) problems.push(problem);
  }
  const named = /\bprocess\s*\.\s*env\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/g;
  for (const match of text.matchAll(named)) {
    const name = match[1] ?? '';
    if (!ALLOWED_VARIABLES.includes(name)) problems.push(`reads ${name}`);
  }
  const indexed = /\bprocess\s*\.\s*env\s*\[([^\]]*)\]/g;
  for (const match of text.matchAll(indexed)) {
    const name = /^\s*(['"`])(\w+)\1\s*$/.exec(match[1] ?? '')?.[2] ?? '(computed)';
    if (!ALLOWED_VARIABLES.includes(name)) problems.push(`reads ${name}`);
  }
  // The whole environment, other than a destructuring of the allowed names only.
  const whole = /\bprocess\s*\.\s*env\b(?!\s*(?:\?\.|\.|\[))/g;
  for (const match of text.matchAll(whole)) {
    if (!destructuresAllowed(text.slice(0, match.index))) problems.push('the whole environment');
  }
  return problems;
};

const scriptText = (): string => {
  if (!existsSync(SCRIPT_PATH)) throw new Error(MISSING);
  return readFileSync(SCRIPT_PATH, 'utf8');
};

describe("0026 criterion 9 and rule 8: the script's text", () => {
  it('imports only node: modules, runs no command and writes no file', () => {
    expect(textProblems(scriptText())).toEqual([]);
  });

  it('exports deliver', async () => {
    const script = await loadScript();
    expect(typeof script.deliver).toBe('function');
  });

  const SAMPLE = [
    "import { readFile, lstat } from 'node:fs/promises';",
    "import { join } from 'node:path';",
    'export const deliver = async (input) => ({ result: "ok" });',
    "const repo = process.env.PRIVATE_REPO ?? '';",
    "const dry = process.env['CIVIC_DRY_RUN'] === '1';",
  ].join('\n');

  it('the check passes an invented compliant script', () => {
    expect(textProblems(SAMPLE)).toEqual([]);
    const destructured = "const { NOTIFIER_TOKEN = '', PRIVATE_REPO: repo } = process.env;";
    expect(textProblems(`${SAMPLE}\n${destructured}\n`)).toEqual([]);
  });

  const LIB = ['un', 'dici'].join('');
  const BREAKS: ReadonlyArray<readonly [label: string, extra: string]> = [
    ['an import from a package', `import { fetch } from '${LIB}';`],
    ['an import from the project', "import { x } from '../src/notify/alerts.js';"],
    ['a bare import of a package', `import '${LIB}';`],
    ['an import without the node: prefix', "import { readFile } from 'fs/promises';"],
    ['a dynamic import of a package', `const m = await import('${LIB}');`],
    ['a dynamic import of a computed name', 'const m = await import(name);'],
    ['a require', "const fs = require('node:fs');"],
    ['createRequire', "import { createRequire } from 'node:module';"],
    ['a re-export of a package', `export { fetch } from '${LIB}';`],
    ['child_process', "import { execFile } from 'node:child_process';"],
    ['writeFile', "await writeFile('x', 'y');"],
    ['writeFileSync', "writeFileSync('x', 'y');"],
    ['appendFile', "await appendFile('x', 'y');"],
    ['rename', "await rename('x', 'y');"],
    ['rm', "await rm('x');"],
    ['unlink', "await unlink('x');"],
    ['another variable read', 'const home = process.env.HOME;'],
    ['another variable read by index', "const home = process.env['HOME'];"],
    ['a variable read by a computed name', 'const value = process.env[name];'],
    ['the whole environment', 'const all = process.env;'],
    ['the whole environment handed on', 'run(process.env);'],
    ['another variable destructured', 'const { HOME } = process.env;'],
  ];
  for (const [label, extra] of BREAKS) {
    it(`the check catches ${label}`, () => {
      expect(textProblems(`${SAMPLE}\n${extra}\n`)).not.toEqual([]);
    });
  }
});
