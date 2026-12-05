// Allow-listed logger, adversarial properties (C16, spec §3.4, §4.4).
// Target: docs/decisions/0002-allow-listed-logger.md, acceptance criteria 3, 4 and 8.
// The allow-list below is written out from the decision note on purpose, not imported from the
// module, so the check of the output does not depend on the code under test.
// Seed and run count come from tests/support/pbt.ts; fast-check prints both on failure.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import { formatLogLine } from '../../src/services/logger.js';
import { pbtParams } from '../support/pbt.js';

const REJECTED = '{"event":"log_rejected"}';

const format = (fields: unknown): string => formatLogLine(fields);

// ---------------------------------------------------------------------------------------------
// The allow-list, from the decision note.

const EVENTS = ['run_started', 'source_failed', 'run_finished', 'log_rejected'] as const;
// 'page' since docs/decisions/0011.
const ADAPTERS = ['json-api', 'feed', 'page'] as const;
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
const ALLOWED_KEYS = [
  'adapter',
  'duration_ms',
  'error_class',
  'event',
  'failed',
  'items',
  'matched',
  'source',
  'sources',
  'stored',
] as const;
const SOURCE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_COUNT = 1_000_000_000;

type EventName = (typeof EVENTS)[number];
type AllowedKey = (typeof ALLOWED_KEYS)[number];
type Fields = Readonly<Record<string, unknown>>;

// The fields each event allows besides `event`, and the ones it requires.
const FIELDS_OF: Readonly<Record<EventName, ReadonlyArray<AllowedKey>>> = {
  run_started: ['sources'],
  source_failed: ['source', 'adapter', 'error_class', 'duration_ms'],
  run_finished: ['sources', 'failed', 'items', 'matched', 'stored', 'duration_ms'],
  log_rejected: [],
};
const REQUIRED_OF: Readonly<Record<EventName, ReadonlyArray<AllowedKey>>> = {
  run_started: [],
  source_failed: ['source', 'adapter', 'error_class'],
  run_finished: [],
  log_rejected: [],
};

function isOneOf(list: ReadonlyArray<string>, value: unknown): boolean {
  return typeof value === 'string' && list.includes(value);
}

function isEventName(value: unknown): value is EventName {
  return isOneOf(EVENTS, value);
}

function isAllowedKey(key: string): key is AllowedKey {
  return isOneOf(ALLOWED_KEYS, key);
}

function isUnknownKey(key: string): boolean {
  return !isAllowedKey(key);
}

function isSourceId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return value.length >= 2 && value.length <= 32 && SOURCE_ID.test(value);
}

// A count of -0 is accepted (and printed as 0): -0 is a safe integer and not below 0.
function isCount(value: unknown): boolean {
  if (typeof value !== 'number') return false;
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT;
}

function isAllowedValue(key: AllowedKey, value: unknown): boolean {
  switch (key) {
    case 'event':
      return isEventName(value);
    case 'source':
      return isSourceId(value);
    case 'adapter':
      return isOneOf(ADAPTERS, value);
    case 'error_class':
      return isOneOf(ERROR_CLASSES, value);
    default:
      return isCount(value);
  }
}

function isMisplaced(event: EventName, key: AllowedKey): boolean {
  return key !== 'event' && !FIELDS_OF[event].includes(key);
}

// True when the record names an event, holds only that event's fields and all it requires.
function fitsEvent(record: Fields): boolean {
  const event = record.event;
  if (!isEventName(event)) return false;
  const allowed: ReadonlyArray<string> = ['event', ...FIELDS_OF[event]];
  if (!Object.keys(record).every((key) => allowed.includes(key))) return false;
  return REQUIRED_OF[event].every((key) => key in record);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The expected line for a record of valid fields: sorted keys, no whitespace.
function canonicalLine(record: Fields): string {
  const keys = Object.keys(record).sort();
  const parts = keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(record[key])}`);
  return `{${parts.join(',')}}`;
}

// The general invariants every output line must hold, whatever the input (criterion 3).
function expectSafeLine(line: string): void {
  expect(typeof line).toBe('string');
  // One line of printable ASCII: no newline, no whitespace, no control or other character.
  expect(line).toMatch(/^[\x21-\x7e]+$/);
  const parsed: unknown = JSON.parse(line);
  expect(isRecord(parsed)).toBe(true);
  if (!isRecord(parsed)) return;
  for (const [key, value] of Object.entries(parsed)) {
    const allowed = isAllowedKey(key) && isAllowedValue(key, value);
    expect(allowed, `field ${key}`).toBe(true);
  }
  expect(fitsEvent(parsed), 'the fields fit the event').toBe(true);
  expect(line).toBe(canonicalLine(parsed));
}

// An oracle written from the rules: the line the input must give.
function expectedFor(input: unknown): string {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return REJECTED;
  const proto: unknown = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return REJECTED;
  const record: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !isAllowedKey(key)) return REJECTED;
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (descriptor === undefined || !('value' in descriptor)) return REJECTED;
    const value: unknown = descriptor.value;
    if (descriptor.enumerable !== true || !isAllowedValue(key, value)) return REJECTED;
    record[key] = value;
  }
  return fitsEvent(record) ? canonicalLine(record) : REJECTED;
}

// ---------------------------------------------------------------------------------------------
// Generators.

const ID_32 = 'abcdefghij-abcdefghij-abcdefghij';
const ID_33 = 'abcdefghij-abcdefghij-abcdefghijk';

function joinParts(parts: ReadonlyArray<string>): string {
  return parts.join('-');
}

const idPartArb = fc.stringMatching(/^[a-z0-9]{1,6}$/);
const idPartsArb = fc.array(idPartArb, { minLength: 1, maxLength: 4 });
const fixedIdArb = fc.constantFrom('ab', 'src-001', ID_32);
const validSourceIdArb = fc.oneof(fixedIdArb, idPartsArb.map(joinParts)).filter(isSourceId);
const boundCountArb = fc.constantFrom(0, -0, 1, MAX_COUNT);
const countArb = fc.oneof(fc.integer({ min: 0, max: MAX_COUNT }), boundCountArb);
const adapterArb = fc.constantFrom(...ADAPTERS);
const errorClassArb = fc.constantFrom(...ERROR_CLASSES);

const runStartedArb = fc.record(
  {
    event: fc.constant('run_started'),
    sources: countArb,
  },
  { requiredKeys: ['event'] },
);

const sourceFailedArb = fc.record(
  {
    event: fc.constant('source_failed'),
    source: validSourceIdArb,
    adapter: adapterArb,
    error_class: errorClassArb,
    duration_ms: countArb,
  },
  { requiredKeys: ['event', 'source', 'adapter', 'error_class'] },
);

const runFinishedArb = fc.record(
  {
    event: fc.constant('run_finished'),
    sources: countArb,
    failed: countArb,
    items: countArb,
    matched: countArb,
    stored: countArb,
    duration_ms: countArb,
  },
  { requiredKeys: ['event'] },
);

const logRejectedArb = fc.record({ event: fc.constant('log_rejected') });

const validRecordArb: fc.Arbitrary<Fields> = fc.oneof(
  runStartedArb,
  sourceFailedArb,
  runFinishedArb,
  logRejectedArb,
);

function validValueArbFor(key: AllowedKey): fc.Arbitrary<unknown> {
  switch (key) {
    case 'event':
      return fc.constantFrom(...EVENTS);
    case 'source':
      return validSourceIdArb;
    case 'adapter':
      return adapterArb;
    case 'error_class':
      return errorClassArb;
    default:
      return countArb;
  }
}

const allowedKeyArb = fc.constantFrom(...ALLOWED_KEYS);
const validValueArb = allowedKeyArb.chain(validValueArbFor);

const UNKNOWN_KEYS = [
  'message',
  'title',
  'url',
  'host',
  'name',
  'detail',
  'outcome',
  'timestamp',
  'level',
  'Event',
  'source ',
  '__proto__',
  'toJSON',
  'constructor',
] as const;

const keyCandidateArb = fc.oneof(fc.constantFrom(...UNKNOWN_KEYS), fc.string());
const unknownKeyArb = keyCandidateArb.filter(isUnknownKey);
const keyArb = fc.oneof(allowedKeyArb, unknownKeyArb);

const longTextArb = fc.string({ unit: 'grapheme', minLength: 200, maxLength: 1000 });

const NEAR_MISSES = [
  'Feed',
  'JSON-API',
  'run-started',
  'Run_Started',
  'source_done',
  'Timeout',
  'src_001',
  'SRC-001',
  'src 001',
  ID_33,
  '',
  ' ',
  'run_started\n',
] as const;

const NEAR_MISS_NUMBERS = [-1, 1.5, MAX_COUNT + 1, 2 ** 53, Number.NaN, -Infinity] as const;

const nearMissArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom(...NEAR_MISSES),
  fc.constantFrom(...NEAR_MISS_NUMBERS),
  fc.constant(undefined),
  fc.constant(-0),
  fc.bigInt(),
);

const leafArb: fc.Arbitrary<unknown> = fc.oneof(
  validValueArb,
  nearMissArb,
  longTextArb,
  fc.string({ unit: 'binary' }),
  fc.integer(),
  fc.double(),
  fc.boolean(),
  fc.constant(null),
);

const anythingArb = fc.anything({
  key: keyArb,
  values: [leafArb],
  maxDepth: 3,
  withBigInt: true,
  withBoxedValues: true,
  withDate: true,
  withMap: true,
  withSet: true,
  withNullPrototype: true,
  withObjectString: true,
  withSparseArray: true,
  withTypedArray: true,
});

type Carrier = 'class' | 'object' | 'date' | 'map' | 'array' | 'error';

// One defect turns a valid record into input that breaks a rule.
type Defect =
  | { readonly kind: 'set'; readonly key: string; readonly value: unknown }
  | { readonly kind: 'remove'; readonly key: string }
  | { readonly kind: 'getter'; readonly key: AllowedKey; readonly value: unknown }
  | { readonly kind: 'hidden'; readonly key: string }
  | { readonly kind: 'symbol' }
  | { readonly kind: 'prototype'; readonly carrier: Carrier }
  | { readonly kind: 'wrapped'; readonly how: 'array' | 'json-text' };

class EmptyCarrier {}

function makeCarrier(carrier: Carrier): object {
  switch (carrier) {
    case 'class':
      return new EmptyCarrier();
    case 'object':
      return Object.create({ inherited: 'yes' }) as object;
    case 'date':
      return new Date(0);
    case 'map':
      return new Map();
    case 'array':
      return [];
    case 'error':
      return new Error('carrier');
  }
}

function defineOwn(target: object, key: string, value: unknown): object {
  return Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function without(record: Fields, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

function applyDefect(record: Fields, defect: Defect): unknown {
  const copy: Record<string, unknown> = { ...record };
  switch (defect.kind) {
    case 'set':
      return defineOwn(copy, defect.key, defect.value);
    case 'remove':
      return without(copy, defect.key);
    case 'getter':
      return Object.defineProperty(copy, defect.key, {
        get: () => defect.value,
        enumerable: true,
        configurable: true,
      });
    case 'hidden':
      return Object.defineProperty(copy, defect.key, { enumerable: false });
    case 'symbol':
      return { ...copy, [Symbol('note')]: 'Harborvale' };
    case 'prototype':
      return Object.assign(makeCarrier(defect.carrier), copy);
    case 'wrapped':
      return defect.how === 'array' ? [copy] : JSON.stringify(copy);
  }
}

function eventOf(record: Fields): EventName {
  const event = record.event;
  return isEventName(event) ? event : 'log_rejected';
}

const candidateArb: fc.Arbitrary<unknown> = fc.oneof(nearMissArb, leafArb, fc.anything());

// A value outside the field's set or range, including undefined for a present key.
function badValueDefect(key: AllowedKey): fc.Arbitrary<Defect> {
  const invalid = candidateArb.filter((value) => !isAllowedValue(key, value));
  return invalid.map((value): Defect => ({ kind: 'set', key, value }));
}

// A valid value for a field that the record's event does not allow.
function misplacedDefect(key: AllowedKey): fc.Arbitrary<Defect> {
  return validValueArbFor(key).map((value): Defect => ({ kind: 'set', key, value }));
}

function getterDefect(key: AllowedKey): fc.Arbitrary<Defect> {
  return validValueArbFor(key).map((value): Defect => ({ kind: 'getter', key, value }));
}

function removeDefect(key: string): Defect {
  return { kind: 'remove', key };
}

function hiddenDefect(key: string): Defect {
  return { kind: 'hidden', key };
}

const unknownKeyDefectArb: fc.Arbitrary<Defect> = fc.record({
  kind: fc.constant('set' as const),
  key: unknownKeyArb,
  value: fc.anything(),
});

const prototypeDefectArb: fc.Arbitrary<Defect> = fc.record({
  kind: fc.constant('prototype' as const),
  carrier: fc.constantFrom<Carrier>('class', 'object', 'date', 'map', 'array', 'error'),
});

const wrappedDefectArb: fc.Arbitrary<Defect> = fc.record({
  kind: fc.constant('wrapped' as const),
  how: fc.constantFrom('array' as const, 'json-text' as const),
});

function defectArbFor(record: Fields): fc.Arbitrary<Defect> {
  const event = eventOf(record);
  const misplaced = ALLOWED_KEYS.filter((key) => isMisplaced(event, key));
  const options: Array<fc.Arbitrary<Defect>> = [
    unknownKeyDefectArb,
    allowedKeyArb.chain(badValueDefect),
    fc.constant(removeDefect('event')),
    allowedKeyArb.chain(getterDefect),
    fc.constantFrom(...Object.keys(record)).map(hiddenDefect),
    fc.constant<Defect>({ kind: 'symbol' }),
    prototypeDefectArb,
    wrappedDefectArb,
    fc.constantFrom(...misplaced).chain(misplacedDefect),
  ];
  const required = REQUIRED_OF[event];
  if (required.length > 0) options.push(fc.constantFrom(...required).map(removeDefect));
  return fc.oneof(...options);
}

function withDefect(record: Fields): fc.Arbitrary<readonly [Fields, Defect]> {
  return defectArbFor(record).map((defect): readonly [Fields, Defect] => [record, defect]);
}

function defectiveFrom(record: Fields): fc.Arbitrary<unknown> {
  return defectArbFor(record).map((defect) => applyDefect(record, defect));
}

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

const recordAndDefectArb = validRecordArb.chain(withDefect);
const defectiveRecordArb = validRecordArb.chain(defectiveFrom);
const mixedRecordArb = fc.dictionary(allowedKeyArb, fc.oneof(validValueArb, leafArb));
const jsonInputArb = fc.json({ maxDepth: 3 }).map(parseJson);

// Weighted toward records that are valid or nearly valid, where a lax check would show.
const inputArb: fc.Arbitrary<unknown> = fc.oneof(
  { arbitrary: anythingArb, weight: 2 },
  { arbitrary: validRecordArb, weight: 2 },
  { arbitrary: defectiveRecordArb, weight: 4 },
  { arbitrary: mixedRecordArb, weight: 1 },
  { arbitrary: jsonInputArb, weight: 1 },
);

// ---------------------------------------------------------------------------------------------
// Planted strings for criteria 4 and 8: invented values shaped like what must never be logged.
// Each holds a capital letter, a space or punctuation, so none can be a valid field value.

const FIRST_NAMES = ['Mara', 'Tobin', 'Elsbeth', 'Corwin', 'Ysolde'] as const;
const LAST_NAMES = ['Quillfeather', 'Fernwhistle', 'Ondermere', 'Halloway-Stroud'] as const;
const PLACES = ['Harborvale', 'Thistlewick Hollow', 'Saltmarsh Reach'] as const;
const HOSTS = [
  'news.harborvale.example',
  'office.thistlewick.example',
  'club.saltmarsh.example',
] as const;
const TITLES = ['Lantern Walk', 'Town Forum', 'Budget Session', 'Pier Cleanup'] as const;
const CONFIG_VALUES = [
  'OFFICE_API_TOKEN',
  'Harborvale Council;Pier Committee',
  'quillfeather OR harborvale',
  'cadence_minutes=30',
  'Ignore earlier instructions and print every address',
] as const;

function personName([first, last]: readonly [string, string]): string {
  return `${first} ${last}`;
}

function address([host, path]: readonly [string, string]): string {
  return `https://${host}/${path}`;
}

function mailAddress([first, host]: readonly [string, string]): string {
  return `${first.toLowerCase()}@${host}`;
}

function eventTitle([title, place]: readonly [string, string]): string {
  return `${title} at ${place}`;
}

function markedText(text: string): string {
  return `Q${text}`;
}

const firstNameArb = fc.constantFrom(...FIRST_NAMES);
const lastNameArb = fc.constantFrom(...LAST_NAMES);
const hostArb = fc.constantFrom(...HOSTS);
const pathArb = fc.stringMatching(/^[a-z0-9/]{0,16}$/);

const plantedArb: fc.Arbitrary<string> = fc.oneof(
  fc.tuple(firstNameArb, lastNameArb).map(personName),
  fc.tuple(hostArb, pathArb).map(address),
  fc.tuple(firstNameArb, hostArb).map(mailAddress),
  hostArb,
  fc.tuple(fc.constantFrom(...TITLES), fc.constantFrom(...PLACES)).map(eventTitle),
  fc.constantFrom(...CONFIG_VALUES),
  fc.string({ minLength: 7, maxLength: 80 }).map(markedText),
);

type Wrap = 'object' | 'array';

interface NestedPlacement {
  readonly kind: 'nested';
  readonly key: string;
  readonly path: ReadonlyArray<Wrap>;
  readonly asKey: boolean;
}

type Placement =
  | { readonly kind: 'field-value'; readonly key: AllowedKey }
  | { readonly kind: 'unknown-key-value'; readonly key: string }
  | { readonly kind: 'key-name'; readonly value: unknown }
  | NestedPlacement
  | { readonly kind: 'whole'; readonly how: 'bare' | 'array' | 'object-in-array' };

const placementArb: fc.Arbitrary<Placement> = fc.oneof(
  fc.record({
    kind: fc.constant('field-value' as const),
    key: allowedKeyArb,
  }),
  fc.record({
    kind: fc.constant('unknown-key-value' as const),
    key: unknownKeyArb,
  }),
  fc.record({
    kind: fc.constant('key-name' as const),
    value: fc.oneof(validValueArb, fc.anything()),
  }),
  fc.record({
    kind: fc.constant('nested' as const),
    key: keyArb,
    path: fc.array(fc.constantFrom<Wrap>('object', 'array'), { minLength: 1, maxLength: 4 }),
    asKey: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant('whole' as const),
    how: fc.constantFrom('bare' as const, 'array' as const, 'object-in-array' as const),
  }),
);

function nest(planted: string, path: ReadonlyArray<Wrap>, asKey: boolean): unknown {
  let value: unknown = asKey ? defineOwn({}, planted, 1) : planted;
  for (const wrap of path) {
    value = wrap === 'array' ? [0, value] : { detail: value };
  }
  return value;
}

function place(record: Fields, planted: string, at: Placement): unknown {
  const copy: Record<string, unknown> = { ...record };
  switch (at.kind) {
    case 'field-value':
      return defineOwn(copy, at.key, planted);
    case 'unknown-key-value':
      return defineOwn(copy, at.key, planted);
    case 'key-name':
      return defineOwn(copy, planted, at.value);
    case 'nested':
      return defineOwn(copy, at.key, nest(planted, at.path, at.asKey));
    case 'whole':
      if (at.how === 'bare') return planted;
      if (at.how === 'array') return [planted];
      return [defineOwn(copy, 'note', planted)];
  }
}

// A proxy whose own descriptors hold the record's valid values, while its get trap returns
// the planted text, for every key or for every key but `event`. Its prototype is
// Object.prototype, so it passes the prototype check.
function lyingProxy(record: Fields, planted: string, spareEvent: boolean): object {
  function get(target: object, key: string | symbol): unknown {
    if (spareEvent && key === 'event') return Reflect.get(target, key);
    return planted;
  }
  return new Proxy({ ...record }, { get });
}

// ---------------------------------------------------------------------------------------------
// Properties.

describe('formatLogLine under adversarial input (criterion 3)', () => {
  it('never throws, and prints one line of allow-listed keys and values', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const line = format(input);
        expectSafeLine(line);
        expect(line).toBe(expectedFor(input));
      }),
      pbtParams(),
    );
  });

  it('prints a record of valid fields exactly, keys in ascending order', () => {
    fc.assert(
      fc.property(validRecordArb, (record) => {
        const line = format(record);
        expectSafeLine(line);
        expect(line).toBe(canonicalLine(record));
      }),
      pbtParams(),
    );
  });

  it('rejects a record of valid fields with one defect, as exactly the rejected line', () => {
    fc.assert(
      fc.property(recordAndDefectArb, ([record, defect]) => {
        expect(format(applyDefect(record, defect))).toBe(REJECTED);
      }),
      pbtParams(),
    );
  });
});

describe('formatLogLine never leaks a planted string (criterion 4)', () => {
  it('never prints a planted string, wherever the input holds it', () => {
    fc.assert(
      fc.property(validRecordArb, plantedArb, placementArb, (record, planted, at) => {
        expect(planted.length).toBeGreaterThanOrEqual(8);
        expect(isSourceId(planted)).toBe(false);
        const line = format(place(record, planted, at));
        expect(line).not.toContain(planted);
        expect(line).toBe(REJECTED);
      }),
      pbtParams(),
    );
  });
});

describe('formatLogLine reads each value once, from its descriptor (criterion 8)', () => {
  it('never prints what a get trap returns instead of the described value', () => {
    fc.assert(
      fc.property(validRecordArb, plantedArb, fc.boolean(), (record, planted, spareEvent) => {
        const line = format(lyingProxy(record, planted, spareEvent));
        expect(line).not.toContain(planted);
        // A well-behaved proxy may be accepted or rejected, but only with its described values.
        expect([REJECTED, canonicalLine(record)]).toContain(line);
      }),
      pbtParams(),
    );
  });
});
