// Allow-listed logger, the pure formatter (C16, spec §3.4).
// Target: docs/decisions/0002-allow-listed-logger.md, acceptance criteria 1, 2, 5, 7 and 8.
// Every value below is invented. Expected lines are written out by hand, not computed.
import { describe, expect, it } from '@effect/vitest';

import { formatLogLine, type LogFields } from '../../src/services/logger.js';

const REJECTED = '{"event":"log_rejected"}';

const format = (fields: unknown): string => formatLogLine(fields);

// A 32-character and a 33-character string, both otherwise in the source id shape.
const ID_32 = 'abcdefghij-abcdefghij-abcdefghij';
const ID_33 = 'abcdefghij-abcdefghij-abcdefghijk';

const PLANTED = 'Mara Quillfeather at https://desk.harborvale.example/';

const ERROR_CLASSES = [
  'network',
  'timeout',
  'http_client_error',
  'http_server_error',
  'malformed',
  'too_large',
  'config',
  'storage',
  'internal',
] as const;

const COUNT_KEYS = ['sources', 'items', 'matched', 'stored', 'failed', 'duration_ms'] as const;

const SOURCE_IDS = ['src-001', 'ab', ID_32, 'a1-b2-c3'] as const;

type CountKey = (typeof COUNT_KEYS)[number];

type Accepted = readonly [name: string, fields: Record<string, unknown>, expected: string];

type BadValue = readonly [key: string, label: string, value: unknown];

// The smallest valid input of each event. Plain strings: formatLogLine takes unknown.
const RUN_STARTED: Readonly<Record<string, unknown>> = { event: 'run_started' };
const RUN_FINISHED: Readonly<Record<string, unknown>> = { event: 'run_finished' };
const LOG_REJECTED: Readonly<Record<string, unknown>> = { event: 'log_rejected' };
const SOURCE_FAILED: Readonly<Record<string, unknown>> = {
  event: 'source_failed',
  source: 'src-001',
  adapter: 'feed',
  error_class: 'network',
};

const BASE_OF: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  run_started: RUN_STARTED,
  source_failed: SOURCE_FAILED,
  run_finished: RUN_FINISHED,
  log_rejected: LOG_REJECTED,
};

// A valid value for each field, used to put a field on an event that does not allow it.
const VALID_VALUE: Readonly<Record<string, unknown>> = {
  sources: 4,
  source: 'src-002',
  adapter: 'json-api',
  error_class: 'timeout',
  failed: 1,
  items: 9,
  matched: 2,
  stored: 2,
  duration_ms: 350,
};

// Every field each event does not allow, written out from the table in the note.
const MISPLACED: ReadonlyArray<readonly [event: string, key: string]> = [
  ['run_started', 'source'],
  ['run_started', 'adapter'],
  ['run_started', 'error_class'],
  ['run_started', 'failed'],
  ['run_started', 'items'],
  ['run_started', 'matched'],
  ['run_started', 'stored'],
  ['run_started', 'duration_ms'],
  ['source_failed', 'sources'],
  ['source_failed', 'failed'],
  ['source_failed', 'items'],
  ['source_failed', 'matched'],
  ['source_failed', 'stored'],
  ['run_finished', 'source'],
  ['run_finished', 'adapter'],
  ['run_finished', 'error_class'],
  ['log_rejected', 'sources'],
  ['log_rejected', 'source'],
  ['log_rejected', 'adapter'],
  ['log_rejected', 'error_class'],
  ['log_rejected', 'failed'],
  ['log_rejected', 'items'],
  ['log_rejected', 'matched'],
  ['log_rejected', 'stored'],
  ['log_rejected', 'duration_ms'],
];

class FieldsCarrier {
  readonly event = 'run_started';
}

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

// A boxed primitive, built without `new String`.
function boxed(value: string): unknown {
  return Object(value) as unknown;
}

function withEvent(target: object): object {
  return Object.assign(target, { event: 'run_started' });
}

function withGetter(base: object, key: string, get: () => unknown): object {
  return Object.defineProperty(base, key, { get, enumerable: true, configurable: true });
}

function withSetterOnly(base: object, key: string): object {
  return Object.defineProperty(base, key, {
    set: (_value: unknown) => {},
    enumerable: true,
    configurable: true,
  });
}

function withHidden(base: object, key: string, value: unknown): object {
  return Object.defineProperty(base, key, { value, enumerable: false, configurable: true });
}

function without(base: object, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(base).filter(([name]) => name !== key));
}

function explode(): never {
  throw new Error(PLANTED);
}

// A getOwnPropertyDescriptor trap that describes the fields of SOURCE_FAILED as data properties.
function describeFailed(_target: object, key: string | symbol): PropertyDescriptor | undefined {
  if (typeof key !== 'string' || !(key in SOURCE_FAILED)) return undefined;
  return { value: SOURCE_FAILED[key], enumerable: true, writable: true, configurable: true };
}

const REQUIRED_OF_SOURCE_FAILED = ['source', 'adapter', 'error_class'] as const;

function countRows(key: CountKey): ReadonlyArray<Accepted> {
  return [0, 7, 1_000_000_000].map((n): Accepted => [
    `${key} ${n}`,
    { event: 'run_finished', [key]: n },
    key === 'duration_ms'
      ? `{"duration_ms":${n},"event":"run_finished"}`
      : `{"event":"run_finished","${key}":${n}}`,
  ]);
}

const BAD_COUNTS: ReadonlyArray<readonly [label: string, value: unknown]> = [
  ['negative', -1],
  ['fractional', 1.5],
  ['above the upper bound', 1_000_000_001],
  ['the largest safe integer', Number.MAX_SAFE_INTEGER],
  ['an unsafe integer', 2 ** 53],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['-Infinity', Number.NEGATIVE_INFINITY],
  ['a numeric string', '20'],
  ['a bigint', 20n],
  ['null', null],
  ['undefined', undefined],
  ['a boolean', true],
  ['an array', [20]],
  ['an object with valueOf', { valueOf: () => 20 }],
];

function badCountRows(key: CountKey): ReadonlyArray<BadValue> {
  return BAD_COUNTS.map(([label, value]): BadValue => [key, label, value]);
}

// The input for a bad value: the smallest valid input of an event that allows the field.
function inputWith(key: string, value: unknown): Record<string, unknown> {
  if (key === 'event') return { event: value };
  if (key === 'source' || key === 'adapter' || key === 'error_class') {
    return { ...SOURCE_FAILED, [key]: value };
  }
  return { event: 'run_finished', [key]: value };
}

describe('formatLogLine: each event with every field it allows (criterion 1)', () => {
  it('prints run_started with sources', () => {
    const fields: LogFields = { event: 'run_started', sources: 3 };
    expect(format(fields)).toBe('{"event":"run_started","sources":3}');
  });

  it('prints source_failed with every field, keys in ascending order', () => {
    // Written in descending key order on purpose: the output order must not follow the input.
    const fields = {
      source: 'src-001',
      event: 'source_failed',
      error_class: 'timeout',
      duration_ms: 412,
      adapter: 'json-api',
    };
    expect(format(fields)).toBe(
      '{"adapter":"json-api","duration_ms":412,"error_class":"timeout","event":"source_failed","source":"src-001"}',
    );
  });

  it('prints run_finished with every field, keys in ascending order', () => {
    const fields: LogFields = {
      stored: 2,
      sources: 3,
      matched: 2,
      items: 20,
      failed: 1,
      event: 'run_finished',
      duration_ms: 1200,
    };
    expect(format(fields)).toBe(
      '{"duration_ms":1200,"event":"run_finished","failed":1,"items":20,"matched":2,"sources":3,"stored":2}',
    );
  });

  it('prints log_rejected, which allows no other field', () => {
    expect(format({ event: 'log_rejected' })).toBe('{"event":"log_rejected"}');
  });

  it('prints the example line of the decision note', () => {
    const fields = {
      event: 'source_failed',
      source: 'src-001',
      adapter: 'feed',
      error_class: 'timeout',
      duration_ms: 412,
    };
    expect(format(fields)).toBe(
      '{"adapter":"feed","duration_ms":412,"error_class":"timeout","event":"source_failed","source":"src-001"}',
    );
  });

  it('omits absent optional fields', () => {
    expect(format({ event: 'run_started' })).toBe('{"event":"run_started"}');
    expect(format({ event: 'run_finished' })).toBe('{"event":"run_finished"}');
    expect(format(SOURCE_FAILED)).toBe(
      '{"adapter":"feed","error_class":"network","event":"source_failed","source":"src-001"}',
    );
  });

  it('returns a line without a trailing newline', () => {
    const line = format({ event: 'run_started' });
    expect(line.endsWith('\n')).toBe(false);
    expect(line).not.toMatch(/[\r\n]/);
  });
});

describe('formatLogLine: each field accepted and rejected (criterion 2)', () => {
  const accepted: ReadonlyArray<Accepted> = [
    ['event run_started', { event: 'run_started' }, '{"event":"run_started"}'],
    ['event run_finished', { event: 'run_finished' }, '{"event":"run_finished"}'],
    ['event log_rejected', { event: 'log_rejected' }, '{"event":"log_rejected"}'],
    [
      'event source_failed',
      SOURCE_FAILED,
      '{"adapter":"feed","error_class":"network","event":"source_failed","source":"src-001"}',
    ],
    ...SOURCE_IDS.map((id): Accepted => [
      `source ${id}`,
      { ...SOURCE_FAILED, source: id },
      `{"adapter":"feed","error_class":"network","event":"source_failed","source":"${id}"}`,
    ]),
    // 'page' since docs/decisions/0011: a page source that fails is logged like any other.
    ...(['json-api', 'feed', 'page'] as const).map((a): Accepted => [
      `adapter ${a}`,
      { ...SOURCE_FAILED, adapter: a },
      `{"adapter":"${a}","error_class":"network","event":"source_failed","source":"src-001"}`,
    ]),
    ...ERROR_CLASSES.map((e): Accepted => [
      `error_class ${e}`,
      { ...SOURCE_FAILED, error_class: e },
      `{"adapter":"feed","error_class":"${e}","event":"source_failed","source":"src-001"}`,
    ]),
    ...COUNT_KEYS.flatMap(countRows),
    [
      'sources on run_started',
      { event: 'run_started', sources: 0 },
      '{"event":"run_started","sources":0}',
    ],
    [
      'duration_ms on source_failed',
      { ...SOURCE_FAILED, duration_ms: 0 },
      '{"adapter":"feed","duration_ms":0,"error_class":"network","event":"source_failed","source":"src-001"}',
    ],
    [
      'a count of -0, printed as 0',
      { event: 'run_finished', items: -0 },
      '{"event":"run_finished","items":0}',
    ],
    [
      'duration_ms of -0, printed as 0',
      { event: 'run_finished', duration_ms: -0 },
      '{"duration_ms":0,"event":"run_finished"}',
    ],
  ];

  it.each(accepted)('accepts %s', (_name, fields, expected) => {
    expect(format(fields)).toBe(expected);
  });

  it('prints the upper bound of a count as a plain integer', () => {
    expect(format({ event: 'run_finished', duration_ms: 1_000_000_000 })).toBe(
      '{"duration_ms":1000000000,"event":"run_finished"}',
    );
  });

  // Each row puts one bad value into the smallest valid input of an event that allows the field.
  const badValues: ReadonlyArray<BadValue> = [
    ['event', 'removed from the list', 'source_done'],
    ['event', 'not in the list', 'run_start'],
    ['event', 'in another case', 'Run_Started'],
    ['event', 'with a trailing space', 'run_started '],
    ['event', 'empty', ''],
    ['event', 'a number', 1],
    ['event', 'null', null],
    ['event', 'undefined', undefined],
    ['event', 'an array', ['run_started']],
    ['event', 'an object', { name: 'run_started' }],
    ['source', 'of 1 character', 'a'],
    ['source', 'empty', ''],
    ['source', 'with a leading hyphen', '-src-001'],
    ['source', 'with a trailing hyphen', 'src-001-'],
    ['source', 'with a double hyphen', 'src--001'],
    ['source', 'with an underscore', 'src_001'],
    ['source', 'with a dot', 'src.001'],
    ['source', 'a number', 1],
    ['source', 'null', null],
    ['source', 'undefined', undefined],
    ['source', 'an array', ['src-001']],
    ['source', 'an object with toString', { toString: () => 'src-001' }],
    ['source', 'a boxed string', boxed('src-001')],
    ['adapter', 'in another case', 'Feed'],
    ['adapter', 'with an underscore', 'json_api'],
    ['adapter', 'not in the list', 'rss reader'],
    ['adapter', 'empty', ''],
    ['adapter', 'a number', 0],
    ['adapter', 'null', null],
    ['adapter', 'undefined', undefined],
    ['adapter', 'a boxed string', boxed('feed')],
    ['error_class', 'in another case', 'Timeout'],
    ['error_class', 'not in the list', 'http_error'],
    ['error_class', 'an error code', 'ETIMEDOUT'],
    ['error_class', 'a status number', 404],
    ['error_class', 'null', null],
    ['error_class', 'undefined', undefined],
    ['error_class', 'an object', { name: 'timeout' }],
    ...COUNT_KEYS.flatMap(badCountRows),
  ];

  it.each(badValues)('rejects %s %s', (key, _label, value) => {
    expect(format(inputWith(key, value))).toBe(REJECTED);
  });

  it.each(MISPLACED)('%s rejects %s, a field of another event', (event, key) => {
    expect(format({ ...BASE_OF[event], [key]: VALID_VALUE[key] })).toBe(REJECTED);
  });

  it.each(REQUIRED_OF_SOURCE_FAILED)('source_failed rejects a missing %s', (key) => {
    expect(format(without(SOURCE_FAILED, key))).toBe(REJECTED);
    expect(format({ ...without(SOURCE_FAILED, key), duration_ms: 5 })).toBe(REJECTED);
  });

  it('source_failed rejects a line with no field but event', () => {
    expect(format({ event: 'source_failed' })).toBe(REJECTED);
    expect(format({ event: 'source_failed', duration_ms: 5 })).toBe(REJECTED);
  });

  const presentUndefined: ReadonlyArray<readonly [name: string, input: unknown]> = [
    ['sources on run_started', { event: 'run_started', sources: undefined }],
    ['duration_ms on source_failed', { ...SOURCE_FAILED, duration_ms: undefined }],
    ['items on run_finished', { event: 'run_finished', items: undefined }],
    ['an unknown key', { event: 'run_started', note: undefined }],
  ];

  it.each(presentUndefined)('rejects a key present as undefined: %s', (_name, input) => {
    expect(format(input)).toBe(REJECTED);
  });

  const badInputs: ReadonlyArray<readonly [name: string, input: unknown]> = [
    ['an empty object', {}],
    ['a missing event', { sources: 3, items: 3 }],
    ['a message key', { event: 'run_started', message: 'starting' }],
    ['a title key', { event: 'run_started', title: 'Lantern Walk at Harborvale Pier' }],
    ['a url key', { ...SOURCE_FAILED, url: 'https://news.harborvale.example/feed.xml' }],
    ['an outcome key, no longer allowed', { ...SOURCE_FAILED, outcome: 'failed' }],
    ['a timestamp key', { event: 'run_started', timestamp: 0 }],
    ['a level key', { event: 'run_started', level: 'info' }],
    ['a key differing in case', { event: 'run_started', Event: 'run_started' }],
    ['a key with a trailing space', { event: 'run_started', 'sources ': 1 }],
    ['a toJSON key', { event: 'run_started', toJSON: () => ({ event: 'run_started' }) }],
    ['an own __proto__ key', parseJson('{"event":"run_started","__proto__":{"items":1}}')],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'run_started'],
    ['a JSON string', '{"event":"run_started"}'],
    ['a number', 42],
    ['a boolean', true],
    ['a bigint', 42n],
    ['a symbol', Symbol('run_started')],
    ['a function', () => ({ event: 'run_started' })],
    ['an array holding valid fields', [{ event: 'run_started' }]],
  ];

  it.each(badInputs)('rejects %s', (_name, input) => {
    expect(format(input)).toBe(REJECTED);
  });

  it('prints nothing of the rejected input, not even key names', () => {
    const line = format({ ...SOURCE_FAILED, source: 'Harborvale Pier' });
    expect(line).toBe(REJECTED);
    expect(line).not.toContain('Harborvale');
    expect(line).not.toContain('adapter');
    expect(line).not.toContain('source');
  });
});

describe('formatLogLine: objects of the wrong kind (criterion 2)', () => {
  // Each value has an own, valid `event` data property, so only its prototype breaks the rules.
  const wrongPrototype: ReadonlyArray<readonly [name: string, make: () => unknown]> = [
    ['a class instance', () => new FieldsCarrier()],
    ['an Object.create object', () => withEvent(Object.create({ note: 'x' }) as object)],
    ['an object inheriting event', () => Object.create({ event: 'run_started' }) as object],
    ['a Map', () => withEvent(new Map([['event', 'run_started']]))],
    ['a Date', () => withEvent(new Date(0))],
    ['an array', () => withEvent([])],
    ['a function', () => withEvent(() => undefined)],
    ['an Error', () => withEvent(new Error('boom'))],
  ];

  it.each(wrongPrototype)('rejects %s', (_name, make) => {
    expect(format(make())).toBe(REJECTED);
  });

  const plainKinds: ReadonlyArray<readonly [name: string, make: () => unknown]> = [
    ['an object literal', () => ({ event: 'run_started' })],
    ['an object with a null prototype', () => withEvent(Object.create(null) as object)],
    ['the output of JSON.parse', () => parseJson('{"event":"run_started"}')],
    ['a frozen object', () => Object.freeze({ event: 'run_started' })],
  ];

  it.each(plainKinds)('accepts %s', (_name, make) => {
    expect(format(make())).toBe('{"event":"run_started"}');
  });

  const getters: ReadonlyArray<readonly [name: string, make: () => unknown]> = [
    ['event as a getter', () => withGetter({}, 'event', () => 'run_started')],
    ['source as a getter', () => withGetter({ ...SOURCE_FAILED }, 'source', () => 'ab')],
    ['items as a getter', () => withGetter({ ...RUN_FINISHED }, 'items', () => 3)],
    ['a getter that throws', () => withGetter({ ...SOURCE_FAILED }, 'source', explode)],
    ['a setter without a getter', () => withSetterOnly({ ...RUN_FINISHED }, 'items')],
  ];

  it.each(getters)('rejects %s', (_name, make) => {
    expect(format(make())).toBe(REJECTED);
  });

  const hiddenKeys: ReadonlyArray<readonly [name: string, make: () => unknown]> = [
    ['an extra symbol key', () => ({ event: 'run_started', [Symbol('note')]: 'Harborvale' })],
    ['a hidden extra key', () => withHidden({ ...RUN_STARTED }, 'note', 'Harborvale')],
    ['a non-enumerable allowed field', () => withHidden({ ...RUN_FINISHED }, 'items', 3)],
    ['a non-enumerable event', () => withHidden({}, 'event', 'run_started')],
  ];

  it.each(hiddenKeys)('rejects %s', (_name, make) => {
    expect(format(make())).toBe(REJECTED);
  });

  it('never throws on a revoked proxy', () => {
    const { proxy, revoke } = Proxy.revocable({ event: 'run_started' }, {});
    revoke();
    expect(format(proxy)).toBe(REJECTED);
  });

  it('never throws on a proxy whose traps all throw', () => {
    const fail = (): never => {
      throw new Error(PLANTED);
    };
    const handler: ProxyHandler<object> = {
      get: fail,
      getPrototypeOf: fail,
      ownKeys: fail,
      getOwnPropertyDescriptor: fail,
      has: fail,
    };
    expect(format(new Proxy({ event: 'run_started' }, handler))).toBe(REJECTED);
  });
});

describe('formatLogLine: a value is read once, from its descriptor (criterion 8)', () => {
  const fail = (): never => {
    throw new Error(PLANTED);
  };

  // Each proxy passes the prototype check: its prototype is Object.prototype.
  const passesPrototype = (): object => Object.prototype;

  // Whether a well-behaved proxy is accepted is not specified: either line is allowed, but
  // only with the values its descriptors hold.
  const allowed = [
    REJECTED,
    '{"adapter":"feed","error_class":"network","event":"source_failed","source":"src-001"}',
  ];

  it('rejects a proxy that throws from ownKeys', () => {
    const handler: ProxyHandler<object> = { getPrototypeOf: passesPrototype, ownKeys: fail };
    expect(format(new Proxy({ ...SOURCE_FAILED }, handler))).toBe(REJECTED);
  });

  it('rejects a proxy that throws from getOwnPropertyDescriptor', () => {
    const handler: ProxyHandler<object> = {
      getPrototypeOf: passesPrototype,
      getOwnPropertyDescriptor: fail,
    };
    expect(format(new Proxy({ ...SOURCE_FAILED }, handler))).toBe(REJECTED);
  });

  it('never prints what a get trap returns instead of the described value', () => {
    const handler: ProxyHandler<object> = {
      getPrototypeOf: passesPrototype,
      get: () => PLANTED,
    };
    const line = format(new Proxy({ ...SOURCE_FAILED }, handler));
    expect(line).not.toContain(PLANTED);
    expect(line).not.toContain('Quillfeather');
    expect(allowed).toContain(line);
  });

  it('never prints planted text that the get trap returns for one field only', () => {
    const handler: ProxyHandler<object> = {
      getPrototypeOf: passesPrototype,
      get: (target, key) => (key === 'source' ? PLANTED : Reflect.get(target, key)),
    };
    const line = format(new Proxy({ ...SOURCE_FAILED }, handler));
    expect(line).not.toContain(PLANTED);
    expect(line).not.toContain('Quillfeather');
    expect(allowed).toContain(line);
  });

  it('never prints a valid-looking id that only the get trap returns', () => {
    const handler: ProxyHandler<object> = {
      getPrototypeOf: passesPrototype,
      get: (target, key) => (key === 'source' ? 'src-999' : Reflect.get(target, key)),
    };
    const line = format(new Proxy({ ...SOURCE_FAILED }, handler));
    expect(line).not.toContain('src-999');
    expect(allowed).toContain(line);
  });

  it('never prints the get trap when the traps invent the descriptors', () => {
    const handler: ProxyHandler<object> = {
      getPrototypeOf: passesPrototype,
      ownKeys: () => Object.keys(SOURCE_FAILED),
      getOwnPropertyDescriptor: describeFailed,
      get: () => PLANTED,
    };
    const line = format(new Proxy({}, handler));
    expect(line).not.toContain(PLANTED);
    expect(allowed).toContain(line);
  });
});

describe('formatLogLine: source is an opaque id, not text (criterion 5)', () => {
  it('has fixtures of the intended lengths', () => {
    expect(ID_32).toHaveLength(32);
    expect(ID_33).toHaveLength(33);
  });

  const rejectedSources: ReadonlyArray<readonly [name: string, source: string]> = [
    ['an address', 'https://news.harborvale.example/feed.xml'],
    ['a host name', 'news.harborvale.example'],
    ['a mail address', 'desk@harborvale.example'],
    ['a string with a space', 'src 001'],
    ['a string with a leading space', ' src-001'],
    ['a string with a trailing space', 'src-001 '],
    ['an uppercase string', 'SRC-001'],
    ['a string with one capital', 'Src-001'],
    ['a 33-character string in the id shape', ID_33],
    ['a 33-character string of one letter', 'a'.repeat(33)],
    ['an invented name', 'Mara Quillfeather'],
  ];

  it.each(rejectedSources)('rejects %s', (_name, source) => {
    const line = format({ ...SOURCE_FAILED, source });
    expect(line).toBe(REJECTED);
    expect(line).not.toContain(source);
  });

  it('accepts the neighbouring valid ids', () => {
    expect(format({ ...SOURCE_FAILED, source: 'src-001' })).toBe(
      '{"adapter":"feed","error_class":"network","event":"source_failed","source":"src-001"}',
    );
    expect(format({ ...SOURCE_FAILED, source: ID_32 })).toBe(
      `{"adapter":"feed","error_class":"network","event":"source_failed","source":"${ID_32}"}`,
    );
  });
});

describe('formatLogLine: the same fields give the same line (criterion 7)', () => {
  it('gives byte-identical lines for two calls with the same fields', () => {
    const fields = {
      event: 'source_failed',
      source: 'src-002',
      adapter: 'feed',
      error_class: 'http_server_error',
      duration_ms: 95,
    };
    const first = format(fields);
    const second = format(fields);
    expect(second).toBe(first);
    expect(first).toBe(
      '{"adapter":"feed","duration_ms":95,"error_class":"http_server_error","event":"source_failed","source":"src-002"}',
    );
  });

  it('gives the same line for equal fields built in a different key order', () => {
    const a = format({ event: 'run_finished', sources: 3, failed: 1, duration_ms: 1200 });
    const b = format({ duration_ms: 1200, failed: 1, sources: 3, event: 'run_finished' });
    expect(b).toBe(a);
    expect(a).toBe('{"duration_ms":1200,"event":"run_finished","failed":1,"sources":3}');
  });

  it('is not affected by other calls in between', () => {
    const fields = { event: 'run_finished', items: 5, matched: 1 } as const;
    const before = format(fields);
    format({ event: 'run_started' });
    format({ event: 'run_started', title: 'Town Forum at Thistlewick Hollow' });
    format(null);
    expect(format(fields)).toBe(before);
  });

  it('gives the same rejected line every time', () => {
    const broken = { event: 'run_started', note: 'Pier Cleanup' };
    expect(format(broken)).toBe(REJECTED);
    expect(format(broken)).toBe(REJECTED);
  });

  it('does not modify its input', () => {
    const fields = { event: 'source_failed', source: 'src-004', adapter: 'feed' };
    const copy = structuredClone(fields);
    format({ ...fields, error_class: 'config' });
    format(fields);
    expect(fields).toEqual(copy);
    expect(Object.keys(fields)).toEqual(Object.keys(copy));
  });
});
