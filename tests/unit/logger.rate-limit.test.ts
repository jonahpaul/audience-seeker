// The allow-listed logger and the class `rate_limited`: docs/decisions/0012, rule 2 and
// acceptance criterion 2 (C16). `rate_limited` joins the allow-list of `error_class` values;
// nothing else about the logger changes, so a value outside the list is still rejected and the
// line still has exactly the fields of 0002. Expected lines are written out by hand.
// Every value below is invented.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';

import { formatLogLine, log, LogSink, type LogFields } from '../../src/services/logger.js';
import { asSourceId } from '../support/config-checks.js';
import { allowListViolation } from '../support/run-layers.js';

const REJECTED = '{"event":"log_rejected"}';

const format = (fields: unknown): string => formatLogLine(fields);

const RATE_LIMITED: Readonly<Record<string, unknown>> = {
  event: 'source_failed',
  source: 'src-001',
  adapter: 'feed',
  error_class: 'rate_limited',
};

function collectingSink() {
  const lines: Array<string> = [];
  const layer = Layer.succeed(LogSink, {
    write: (line: string) => {
      return Effect.sync(() => {
        lines.push(line);
      });
    },
  });
  return { lines, layer };
}

describe('source_failed with error_class rate_limited is printed (criterion 2)', () => {
  it('prints the required fields only, keys in ascending order', () => {
    expect(format(RATE_LIMITED)).toBe(
      '{"adapter":"feed","error_class":"rate_limited","event":"source_failed","source":"src-001"}',
    );
  });

  it('prints it with duration_ms, the one optional field', () => {
    // Written in descending key order on purpose: the output order must not follow the input.
    const fields = {
      source: 'src-017',
      event: 'source_failed',
      error_class: 'rate_limited',
      duration_ms: 88,
      adapter: 'json-api',
    };
    expect(format(fields)).toBe(
      '{"adapter":"json-api","duration_ms":88,"error_class":"rate_limited","event":"source_failed","source":"src-017"}',
    );
  });

  const adapters = ['json-api', 'feed', 'page'] as const;
  it.each(adapters)('prints it for the adapter %s', (adapter) => {
    expect(format({ ...RATE_LIMITED, adapter })).toBe(
      `{"adapter":"${adapter}","error_class":"rate_limited","event":"source_failed","source":"src-001"}`,
    );
  });

  it('the printed line keeps to the allow-list and has exactly the allowed keys', () => {
    const line = format({ ...RATE_LIMITED, duration_ms: 5 });
    expect(allowListViolation(line)).toBeNull();
    const parsed: unknown = JSON.parse(line);
    const keys = typeof parsed === 'object' && parsed !== null ? Object.keys(parsed) : [];
    expect(keys).toEqual(['adapter', 'duration_ms', 'error_class', 'event', 'source']);
  });

  it.effect('log writes the line through the LogSink service', () => {
    const sink = collectingSink();
    const fields: LogFields = {
      event: 'source_failed',
      source: asSourceId('src-002'),
      adapter: 'page',
      error_class: 'rate_limited',
      duration_ms: 412,
    };
    const program = Effect.gen(function* () {
      yield* log(fields);
      expect(sink.lines).toEqual([
        '{"adapter":"page","duration_ms":412,"error_class":"rate_limited","event":"source_failed","source":"src-002"}',
      ]);
    });
    return Effect.provide(program, sink.layer);
  });

  it('every class of the list is still printed, rate_limited among them', () => {
    const classes = [
      'network',
      'timeout',
      'http_client_error',
      'rate_limited',
      'http_server_error',
      'malformed',
      'too_large',
      'config',
      'storage',
      'internal',
    ] as const;
    for (const errorClass of classes) {
      expect(format({ ...RATE_LIMITED, error_class: errorClass }), errorClass).toBe(
        `{"adapter":"feed","error_class":"${errorClass}","event":"source_failed","source":"src-001"}`,
      );
    }
  });
});

describe('a class outside the list is still rejected (criterion 2)', () => {
  const unknown: ReadonlyArray<readonly [label: string, value: unknown]> = [
    ['a made-up class', 'slow_down'],
    ['in another case', 'Rate_Limited'],
    ['all capitals', 'RATE_LIMITED'],
    ['with a hyphen', 'rate-limited'],
    ['with a space', 'rate limited'],
    ['without the separator', 'ratelimited'],
    ['a shorter form', 'rate_limit'],
    ['with a trailing space', 'rate_limited '],
    ['with a leading space', ' rate_limited'],
    ['with a newline', 'rate_limited\n'],
    ['the reason phrase', 'too_many_requests'],
    ['the status as text', '429'],
    ['the status as a number', 429],
    ['an array holding the class', ['rate_limited']],
    ['an object naming the class', { name: 'rate_limited' }],
    ['null', null],
  ];

  it.each(unknown)('rejects %s', (_label, value) => {
    const line = format({ ...RATE_LIMITED, error_class: value });
    expect(line).toBe(REJECTED);
  });

  it('prints nothing of a rejected class', () => {
    const line = format({ ...RATE_LIMITED, error_class: 'Retry after Tamsin Orrell calls' });
    expect(line).toBe(REJECTED);
    expect(line).not.toContain('Tamsin');
  });
});

describe('nothing else about the logger changes (criterion 2)', () => {
  it('rate_limited on source_failed with a field of another event is rejected', () => {
    expect(format({ ...RATE_LIMITED, failed: 1 })).toBe(REJECTED);
    expect(format({ ...RATE_LIMITED, items: 0 })).toBe(REJECTED);
  });

  it('rate_limited with an unknown field is rejected', () => {
    expect(format({ ...RATE_LIMITED, retry_after: 60 })).toBe(REJECTED);
    expect(format({ ...RATE_LIMITED, status: 429 })).toBe(REJECTED);
    expect(format({ ...RATE_LIMITED, url: 'https://desk.quillmere.example/feed.xml' })).toBe(
      REJECTED,
    );
  });

  it('error_class rate_limited is not allowed on other events', () => {
    for (const event of ['run_started', 'run_finished', 'log_rejected']) {
      expect(format({ event, error_class: 'rate_limited' }), event).toBe(REJECTED);
    }
  });

  it('source_failed with rate_limited still needs source and adapter', () => {
    expect(format({ event: 'source_failed', error_class: 'rate_limited', adapter: 'feed' })).toBe(
      REJECTED,
    );
    expect(format({ event: 'source_failed', error_class: 'rate_limited', source: 'src-001' })).toBe(
      REJECTED,
    );
  });

  it('a bad source is still rejected next to rate_limited', () => {
    expect(format({ ...RATE_LIMITED, source: 'desk.quillmere.example' })).toBe(REJECTED);
  });
});
