// Criterion 2 of docs/decisions/0021, the decoder part: decodeEventsConfig (rule 2). The run's
// part (a listing source that is not a configured source, and every refusal failing the run as
// `config` before any request) is in tests/integration/run.events.failures.test.ts, because the
// decoder sees config/events.json alone.
//
// The error is 0001's ConfigError: `_tag` 'ConfigError' and issues of a path and a code. The note
// fixes no path or code for this file; the tests read them as 0001 does for config/sources.json:
// a path built from the file's own key names and indices ('window_days', 'places[0].city',
// 'ticket_hosts[1]', '<unknown>' for a key that is not one), and the codes `missing`,
// `wrong_type`, `unknown_key` and `invalid_value`. Where the note leaves a choice (a repeated
// value, a zone, a date, an element or its list) the tests allow the plausible codes and paths
// and pin only that the refusal happens there.
//
// "Cleaned text of 1 to 100 characters" is tested at its two lengths only; whether surrounding
// white space is refused or trimmed is not settled by the note and not tested.
//
// Every name, place and host is invented; hosts are under .example. The zone names are IANA
// names, as the configured places of 0018's tests are.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import { decodeEventsConfig, type EventsConfig } from '../../src/domain/events-config.js';
import {
  expectNoEcho,
  failureOf,
  isRecord,
  ISSUE_CODES,
  successOf,
} from '../support/config-checks.js';

type Raw = Readonly<Record<string, unknown>>;

interface IssueShape {
  readonly path: string;
  readonly code: string;
}

const TOP_KEYS: ReadonlyArray<string> = [
  'window_days',
  'office_ends',
  'places',
  'ticket_hosts',
  'video_hosts',
  'listing_sources',
];
const PLACE_KEYS: ReadonlyArray<string> = ['city', 'aliases', 'venues', 'time_zone'];

const INDEX = '(?:0|[1-9][0-9]*)';
const alt = (keys: ReadonlyArray<string>): string => `(?:${[...keys, '<unknown>'].join('|')})`;
const PATH = new RegExp(
  `^(?:|${alt(TOP_KEYS)}` +
    `|places\\[${INDEX}\\](?:\\.${alt(PLACE_KEYS)}|\\.(?:aliases|venues)\\[${INDEX}\\])?` +
    `|(?:ticket_hosts|video_hosts|listing_sources)\\[${INDEX}\\])$`,
);

const HARBORVALE: Raw = {
  city: 'Harborvale',
  aliases: ['Harbourvale', 'Harbor Vale'],
  venues: ['Lantern Hall', 'Boathouse Gallery'],
  time_zone: 'America/Chicago',
};

const OLD_QUAY: Raw = {
  city: 'Old Quay',
  aliases: [],
  venues: ['Tide Pavilion'],
  time_zone: 'Etc/GMT-10',
};

const FULL: Raw = {
  window_days: 120,
  office_ends: '2031-07-01',
  places: [HARBORVALE, OLD_QUAY],
  ticket_hosts: ['seatline.example', 'tickets.harborvale.example'],
  video_hosts: ['streamhall.example'],
  listing_sources: ['src-004', 'src-005'],
};

const MINIMAL: Raw = {
  window_days: 1,
  office_ends: null,
  places: [],
  ticket_hosts: [],
  video_hosts: [],
  listing_sources: [],
};

const decode = (input: unknown) => decodeEventsConfig(input);
const decodeOk = (input: unknown): EventsConfig => successOf(decode(input));

const issuesOf = (input: unknown): ReadonlyArray<IssueShape> => {
  const error = failureOf(decode(input));
  expect(error._tag).toBe('ConfigError');
  expect(error.issues.length).toBeGreaterThan(0);
  for (const issue of error.issues) {
    expect(Object.keys(issue).sort()).toEqual(['code', 'path']);
    expect(ISSUE_CODES).toContain(issue.code);
    expect(PATH.test(issue.path), `path ${issue.path}`).toBe(true);
  }
  for (let i = 1; i < error.issues.length; i++) {
    const before = error.issues[i - 1];
    const after = error.issues[i];
    if (before === undefined || after === undefined) continue;
    const ordered =
      before.path < after.path || (before.path === after.path && before.code < after.code);
    expect(ordered, 'issues are unique and sorted by path, then code').toBe(true);
  }
  return error.issues.map((issue) => ({ path: issue.path, code: issue.code }));
};

/** Refused with exactly these issues. */
const expectRejected = (input: unknown, issues: ReadonlyArray<IssueShape>): void => {
  expect(issuesOf(input)).toEqual(issues);
};

/** Refused, and every issue is at one of the paths with one of the codes. */
const expectRejectedAmong = (
  input: unknown,
  paths: ReadonlyArray<string>,
  codes: ReadonlyArray<string>,
): void => {
  for (const issue of issuesOf(input)) {
    expect(paths, `path ${issue.path}`).toContain(issue.path);
    expect(codes, `code ${issue.code} at ${issue.path}`).toContain(issue.code);
  }
};

const withTop = (patch: Raw): Raw => ({ ...FULL, ...patch });
const without = (key: string): Raw =>
  Object.fromEntries(Object.entries(FULL).filter(([name]) => name !== key));
const withPlace = (patch: Raw): Raw => ({ ...FULL, places: [{ ...HARBORVALE, ...patch }] });

const range = (count: number, make: (index: number) => string): string[] =>
  Array.from({ length: count }, (_, index) => make(index));

describe('decodeEventsConfig: what decodes', () => {
  it('a full file gives the camel-case configuration, values as written', () => {
    const decoded = decodeOk(FULL);
    expect(decoded).toEqual({
      windowDays: 120,
      officeEnds: '2031-07-01',
      places: [
        {
          city: 'Harborvale',
          aliases: ['Harbourvale', 'Harbor Vale'],
          venues: ['Lantern Hall', 'Boathouse Gallery'],
          timeZone: 'America/Chicago',
        },
        { city: 'Old Quay', aliases: [], venues: ['Tide Pavilion'], timeZone: 'Etc/GMT-10' },
      ],
      ticketHosts: ['seatline.example', 'tickets.harborvale.example'],
      videoHosts: ['streamhall.example'],
      listingSources: ['src-004', 'src-005'],
    });
  });

  it('the smallest file: one day, no office end and every list empty', () => {
    expect(decodeOk(MINIMAL)).toEqual({
      windowDays: 1,
      officeEnds: null,
      places: [],
      ticketHosts: [],
      videoHosts: [],
      listingSources: [],
    });
  });

  const ACCEPTED: ReadonlyArray<readonly [string, Raw]> = [
    ['window_days 730', withTop({ window_days: 730 })],
    ['a leap day as office_ends', withTop({ office_ends: '2028-02-29' })],
    ['200 places', withTop({ places: range(200, (i) => `Town ${String(i)}`).map(placeNamed) })],
    ['a city of 100 characters', withPlace({ city: 'c'.repeat(100) })],
    ['a city of 1 character', withPlace({ city: 'Q' })],
    ['50 aliases', withPlace({ aliases: range(50, (i) => `Alias ${String(i)}`) })],
    ['50 venues', withPlace({ venues: range(50, (i) => `Venue ${String(i)}`) })],
    ['100 ticket hosts', withTop({ ticket_hosts: range(100, (i) => `t${String(i)}.example`) })],
    ['100 video hosts', withTop({ video_hosts: range(100, (i) => `v${String(i)}.example`) })],
    ['a host with a hyphen and digits', withTop({ video_hosts: ['stream-2.harborvale.example'] })],
    ['the UTC zone', withPlace({ time_zone: 'Etc/UTC' })],
  ];
  for (const [label, input] of ACCEPTED) {
    it(`accepts ${label}`, () => {
      expect(() => decodeOk(input)).not.toThrow();
    });
  }
});

function placeNamed(city: string): Raw {
  return { city, aliases: [], venues: [], time_zone: 'Etc/UTC' };
}

describe('decodeEventsConfig: the example file (criterion 2)', () => {
  const read = (name: string): unknown =>
    JSON.parse(readFileSync(new URL(`../../config/${name}`, import.meta.url), 'utf8'));

  it('config/events.example.json decodes', () => {
    expect(() => decodeOk(read('events.example.json'))).not.toThrow();
  });

  it('its listing sources are sources of config/sources.example.json', () => {
    const sources = read('sources.example.json');
    const list: ReadonlyArray<unknown> =
      isRecord(sources) && Array.isArray(sources['sources']) ? sources['sources'] : [];
    const ids = list.map((source) => (isRecord(source) ? source['id'] : undefined));
    for (const id of decodeOk(read('events.example.json')).listingSources) {
      expect(ids).toContain(id);
    }
  });

  it('its hosts are invented ones under .example', () => {
    const decoded = decodeOk(read('events.example.json'));
    for (const host of [...decoded.ticketHosts, ...decoded.videoHosts]) {
      expect(host.endsWith('.example') || host === 'example', host).toBe(true);
    }
  });
});

describe('decodeEventsConfig: refusals (rule 2)', () => {
  for (const input of [null, [], 'plantedConfigText', 7]) {
    it(`refuses ${JSON.stringify(input)} at the root`, () => {
      expectRejected(input, [{ path: '', code: 'wrong_type' }]);
    });
  }

  for (const key of TOP_KEYS) {
    it(`refuses a file without ${key}`, () => {
      expectRejected(without(key), [{ path: key, code: 'missing' }]);
    });
  }

  it('refuses an unknown key, and does not repeat it', () => {
    const input = withTop({ plantedEventsKey: 'plantedEventsValue' });
    expectRejected(input, [{ path: '<unknown>', code: 'unknown_key' }]);
    expectNoEcho(failureOf(decode(input)), ['plantedEventsKey', 'plantedEventsValue']);
  });

  it('refuses an unknown key in a place', () => {
    expectRejected(withPlace({ plantedPlaceKey: 1 }), [
      { path: 'places[0].<unknown>', code: 'unknown_key' },
    ]);
  });

  for (const key of PLACE_KEYS) {
    it(`refuses a place without ${key}`, () => {
      const place = Object.fromEntries(Object.entries(HARBORVALE).filter(([k]) => k !== key));
      expectRejected({ ...FULL, places: [place] }, [{ path: `places[0].${key}`, code: 'missing' }]);
    });
  }

  const WRONG_TYPE: ReadonlyArray<readonly [string, Raw, string]> = [
    ['window_days as text', withTop({ window_days: '120' }), 'window_days'],
    ['window_days null', withTop({ window_days: null }), 'window_days'],
    ['office_ends as a number', withTop({ office_ends: 20310701 }), 'office_ends'],
    ['places as an object', withTop({ places: {} }), 'places'],
    ['ticket_hosts as text', withTop({ ticket_hosts: 'seatline.example' }), 'ticket_hosts'],
    ['video_hosts null', withTop({ video_hosts: null }), 'video_hosts'],
    ['listing_sources as an object', withTop({ listing_sources: {} }), 'listing_sources'],
    ['a place as text', withTop({ places: ['Harborvale'] }), 'places[0]'],
    ['a city as a number', withPlace({ city: 5 }), 'places[0].city'],
    ['aliases as text', withPlace({ aliases: 'Harbourvale' }), 'places[0].aliases'],
    ['venues null', withPlace({ venues: null }), 'places[0].venues'],
    ['a time zone as a number', withPlace({ time_zone: 10 }), 'places[0].time_zone'],
  ];
  for (const [label, input, path] of WRONG_TYPE) {
    it(`refuses ${label}: wrong_type at ${path}`, () => {
      expectRejected(input, [{ path, code: 'wrong_type' }]);
    });
  }

  it('refuses an element of the wrong type in each list', () => {
    expectRejectedAmong(
      withTop({ ticket_hosts: [7] }),
      ['ticket_hosts', 'ticket_hosts[0]'],
      ['wrong_type'],
    );
    expectRejectedAmong(
      withTop({ video_hosts: [null] }),
      ['video_hosts', 'video_hosts[0]'],
      ['wrong_type'],
    );
    expectRejectedAmong(
      withTop({ listing_sources: [false] }),
      ['listing_sources', 'listing_sources[0]'],
      ['wrong_type'],
    );
    expectRejectedAmong(
      withPlace({ aliases: [3] }),
      ['places[0].aliases', 'places[0].aliases[0]'],
      ['wrong_type'],
    );
    expectRejectedAmong(
      withPlace({ venues: [{}] }),
      ['places[0].venues', 'places[0].venues[0]'],
      ['wrong_type'],
    );
  });

  for (const days of [0, -1, 731, 1.5, 120.25]) {
    it(`refuses window_days ${String(days)}: invalid_value`, () => {
      expectRejected(withTop({ window_days: days }), [
        { path: 'window_days', code: 'invalid_value' },
      ]);
    });
  }

  for (const date of [
    '2027-02-30',
    '2027-13-01',
    '2027-01',
    '04/01/2027',
    '',
    '2031-07-01T00:00',
  ]) {
    it(`refuses office_ends ${JSON.stringify(date)}`, () => {
      expectRejectedAmong(
        withTop({ office_ends: date }),
        ['office_ends'],
        ['invalid_value', 'invalid_date'],
      );
    });
  }

  it('refuses 201 places', () => {
    const places = range(201, (i) => `Town ${String(i)}`).map(placeNamed);
    expectRejectedAmong(withTop({ places }), ['places'], ['invalid_value']);
  });

  const BAD_TEXT: ReadonlyArray<readonly [string, Raw, ReadonlyArray<string>]> = [
    ['an empty city', withPlace({ city: '' }), ['places[0].city']],
    ['a city of 101 characters', withPlace({ city: 'c'.repeat(101) }), ['places[0].city']],
    ['an empty alias', withPlace({ aliases: [''] }), ['places[0].aliases', 'places[0].aliases[0]']],
    [
      'a venue of 101 characters',
      withPlace({ venues: ['v'.repeat(101)] }),
      ['places[0].venues', 'places[0].venues[0]'],
    ],
    [
      '51 aliases',
      withPlace({ aliases: range(51, (i) => `Alias ${String(i)}`) }),
      ['places[0].aliases'],
    ],
    [
      '51 venues',
      withPlace({ venues: range(51, (i) => `Venue ${String(i)}`) }),
      ['places[0].venues'],
    ],
  ];
  for (const [label, input, paths] of BAD_TEXT) {
    it(`refuses ${label}: invalid_value`, () => {
      expectRejectedAmong(input, paths, ['invalid_value']);
    });
  }

  it('refuses a city given twice', () => {
    const input = withTop({ places: [HARBORVALE, { ...OLD_QUAY, city: 'Harborvale' }] });
    expectRejectedAmong(
      input,
      ['places', 'places[1]', 'places[1].city'],
      ['duplicate_id', 'invalid_value'],
    );
  });

  for (const zone of ['Planted/Nowhere', 'Harborvale/Quay', 'harbor time', '+05:00', '']) {
    it(`refuses a zone the runtime does not know: ${JSON.stringify(zone)}`, () => {
      const input = withPlace({ time_zone: zone });
      expectRejectedAmong(input, ['places[0].time_zone'], ['invalid_time_zone', 'invalid_value']);
    });
  }

  const BAD_HOSTS: ReadonlyArray<readonly [string, string]> = [
    ['upper case', 'Seatline.example'],
    ['a scheme', 'https://seatline.example'],
    ['a path', 'seatline.example/tickets'],
    ['a port', 'seatline.example:8443'],
    ['empty', ''],
    ['white space', 'seat line.example'],
    ['user information', 'guest@seatline.example'],
  ];
  for (const key of ['ticket_hosts', 'video_hosts']) {
    for (const [label, host] of BAD_HOSTS) {
      it(`refuses a host in ${key} with ${label}`, () => {
        const input = withTop({ [key]: ['streamhall.example', host] });
        expectRejectedAmong(input, [key, `${key}[1]`], ['invalid_value']);
      });
    }

    it(`refuses a host given twice in ${key}`, () => {
      const input = withTop({ [key]: ['streamhall.example', 'streamhall.example'] });
      expectRejectedAmong(input, [key, `${key}[1]`], ['duplicate_id', 'invalid_value']);
    });

    it(`refuses 101 hosts in ${key}`, () => {
      const input = withTop({ [key]: range(101, (i) => `h${String(i)}.example`) });
      expectRejectedAmong(input, [key], ['invalid_value']);
    });
  }

  for (const id of ['Src-004', 'src 004', 'src_004', '', '-src', 'x'.repeat(40)]) {
    it(`refuses a listing source that is not a source id: ${JSON.stringify(id)}`, () => {
      const input = withTop({ listing_sources: [id] });
      expectRejectedAmong(input, ['listing_sources', 'listing_sources[0]'], ['invalid_value']);
    });
  }

  it('refuses a listing source given twice', () => {
    const input = withTop({ listing_sources: ['src-004', 'src-004'] });
    expectRejectedAmong(
      input,
      ['listing_sources', 'listing_sources[1]'],
      ['duplicate_id', 'invalid_value'],
    );
  });

  it('reports every issue, sorted, and repeats no planted value', () => {
    const planted = 'plantedCityValue'.repeat(8);
    const input = {
      ...FULL,
      window_days: 0,
      places: [{ ...HARBORVALE, city: planted, time_zone: 'Planted/Zone' }],
      video_hosts: 'plantedHostText',
    };
    const issues = issuesOf(input);
    const paths = issues.map((issue) => issue.path);
    expect(paths).toContain('window_days');
    expect(paths).toContain('places[0].city');
    expect(paths).toContain('places[0].time_zone');
    expect(paths).toContain('video_hosts');
    expectNoEcho(failureOf(decode(input)), [planted, 'Planted/Zone', 'plantedHostText']);
  });
});
