// The allow-listed logger and the adapter `rendered-page`: docs/decisions/0013, rule 7 and the
// "Logs" detail of part A (C16). `rendered-page` joins the allow-list of `adapter` values; no
// other field is added, so a value outside the list is still rejected and a source_failed line
// still has exactly the fields of 0002. Expected lines are written out by hand.
// Every value below is invented.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';

import { formatLogLine, log, LogSink, type LogFields } from '../../src/services/logger.js';
import { asSourceId } from '../support/config-checks.js';
import { allowListViolation } from '../support/run-layers.js';

const REJECTED = '{"event":"log_rejected"}';

const format = (fields: unknown): string => formatLogLine(fields);

const RENDERED: Readonly<Record<string, unknown>> = {
  event: 'source_failed',
  source: 'src-006',
  adapter: 'rendered-page',
  error_class: 'timeout',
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

describe('source_failed with adapter rendered-page is printed (rule 7)', () => {
  it('prints the required fields only, keys in ascending order', () => {
    expect(format(RENDERED)).toBe(
      '{"adapter":"rendered-page","error_class":"timeout","event":"source_failed","source":"src-006"}',
    );
  });

  it('prints it with duration_ms, the one optional field', () => {
    // Written in descending key order on purpose: the output order must not follow the input.
    const fields = {
      source: 'src-permits',
      event: 'source_failed',
      error_class: 'malformed',
      duration_ms: 31_250,
      adapter: 'rendered-page',
    };
    expect(format(fields)).toBe(
      '{"adapter":"rendered-page","duration_ms":31250,"error_class":"malformed","event":"source_failed","source":"src-permits"}',
    );
  });

  // The classes a RenderFailure carries, and `malformed` for a page without its container.
  const renderClasses = ['network', 'timeout', 'too_large', 'internal', 'malformed'] as const;
  it.each(renderClasses)('prints it with the class %s', (errorClass) => {
    expect(format({ ...RENDERED, error_class: errorClass })).toBe(
      `{"adapter":"rendered-page","error_class":"${errorClass}","event":"source_failed","source":"src-006"}`,
    );
  });

  it('every class of the list is printed with rendered-page', () => {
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
      const line = format({ ...RENDERED, error_class: errorClass });
      expect(line, errorClass).not.toBe(REJECTED);
      expect(allowListViolation(line), errorClass).toBeNull();
    }
  });

  it('the printed line keeps to the allow-list and has exactly the allowed keys', () => {
    const line = format({ ...RENDERED, duration_ms: 5 });
    expect(allowListViolation(line)).toBeNull();
    const parsed: unknown = JSON.parse(line);
    const keys = typeof parsed === 'object' && parsed !== null ? Object.keys(parsed) : [];
    expect(keys).toEqual(['adapter', 'duration_ms', 'error_class', 'event', 'source']);
  });

  it('the four adapters of 0013 are each printed', () => {
    for (const adapter of ['json-api', 'feed', 'page', 'rendered-page']) {
      expect(format({ ...RENDERED, adapter }), adapter).toBe(
        `{"adapter":"${adapter}","error_class":"timeout","event":"source_failed","source":"src-006"}`,
      );
    }
  });

  it.effect('log writes the line through the LogSink service', () => {
    const sink = collectingSink();
    const fields: LogFields = {
      event: 'source_failed',
      source: asSourceId('src-permits'),
      adapter: 'rendered-page',
      error_class: 'too_large',
      duration_ms: 412,
    };
    const program = Effect.gen(function* () {
      yield* log(fields);
      expect(sink.lines).toEqual([
        '{"adapter":"rendered-page","duration_ms":412,"error_class":"too_large","event":"source_failed","source":"src-permits"}',
      ]);
    });
    return Effect.provide(program, sink.layer);
  });
});

describe('an adapter outside the list is still rejected (rule 7)', () => {
  const unknown: ReadonlyArray<readonly [label: string, value: unknown]> = [
    ['a shorter form', 'rendered'],
    ['with an underscore', 'rendered_page'],
    ['without the separator', 'renderedpage'],
    ['in another case', 'Rendered-Page'],
    ['all capitals', 'RENDERED-PAGE'],
    ['with a space', 'rendered page'],
    ['with a trailing space', 'rendered-page '],
    ['with a leading space', ' rendered-page'],
    ['with a newline', 'rendered-page\n'],
    ['the tool, not the adapter', 'browser'],
    ['another made-up adapter', 'headless'],
    ['the plural', 'rendered-pages'],
    ['an array holding it', ['rendered-page']],
    ['an object naming it', { name: 'rendered-page' }],
    ['null', null],
    ['a number', 4],
  ];

  it.each(unknown)('rejects %s', (_label, value) => {
    expect(format({ ...RENDERED, adapter: value })).toBe(REJECTED);
  });

  it('the test allow-list rejects the same values', () => {
    for (const [label, value] of unknown) {
      const line = JSON.stringify({ ...RENDERED, adapter: value });
      expect(allowListViolation(line), label).not.toBeNull();
    }
  });

  it('prints nothing of a rejected adapter', () => {
    const line = format({ ...RENDERED, adapter: 'rendered at https://permits.harborvale.example' });
    expect(line).toBe(REJECTED);
    expect(line).not.toContain('harborvale');
  });
});

describe('no other log field is added (rule 7)', () => {
  const extra: ReadonlyArray<readonly [label: string, key: string, value: unknown]> = [
    ['the wait selector', 'wait_for', 'table.list tr.entry'],
    ['the address', 'url', 'https://permits.harborvale.example/list'],
    ['a render time', 'render_ms', 1200],
    ['a page size', 'bytes', 2048],
    ['a browser name', 'browser', 'chromium'],
  ];
  it.each(extra)('rendered-page with %s is rejected', (_label, key, value) => {
    expect(format({ ...RENDERED, [key]: value })).toBe(REJECTED);
  });

  it('adapter rendered-page is not allowed on other events', () => {
    for (const event of ['run_started', 'run_finished', 'log_rejected']) {
      expect(format({ event, adapter: 'rendered-page' }), event).toBe(REJECTED);
    }
  });

  it('source_failed with rendered-page still needs source and error_class', () => {
    const base = { event: 'source_failed', adapter: 'rendered-page' };
    expect(format({ ...base, source: 'src-006' })).toBe(REJECTED);
    expect(format({ ...base, error_class: 'timeout' })).toBe(REJECTED);
  });
});
