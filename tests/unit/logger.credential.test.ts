// The allow-listed logger and the class `credential_missing`: docs/decisions/0015, rule 7 (C16).
// `credential_missing` joins the allow-list of `error_class` values; nothing else about the logger
// changes, so a value outside the list is still rejected, a source_failed line still has exactly
// the fields of 0002, and no field can carry a variable's or a parameter's name.
// Expected lines are written out by hand. Every value below is invented.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';

import { formatLogLine, log, LogSink, type LogFields } from '../../src/services/logger.js';
import { asSourceId } from '../support/config-checks.js';
import { allowListViolation } from '../support/run-layers.js';

const REJECTED = '{"event":"log_rejected"}';

const format = (fields: unknown): string => formatLogLine(fields);

const MISSING: Readonly<Record<string, unknown>> = {
  event: 'source_failed',
  source: 'src-tickets',
  adapter: 'json-api',
  error_class: 'credential_missing',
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

describe('source_failed with error_class credential_missing is printed (rule 7)', () => {
  it('prints the required fields only, keys in ascending order', () => {
    expect(format(MISSING)).toBe(
      '{"adapter":"json-api","error_class":"credential_missing","event":"source_failed","source":"src-tickets"}',
    );
  });

  it('prints it with duration_ms, the one optional field', () => {
    // Written in descending key order on purpose: the output order must not follow the input.
    const fields = {
      source: 'src-clips',
      event: 'source_failed',
      error_class: 'credential_missing',
      duration_ms: 0,
      adapter: 'json-api',
    };
    expect(format(fields)).toBe(
      '{"adapter":"json-api","duration_ms":0,"error_class":"credential_missing","event":"source_failed","source":"src-clips"}',
    );
  });

  it('the printed line keeps to the allow-list and has exactly the allowed keys', () => {
    const line = format({ ...MISSING, duration_ms: 3 });
    expect(allowListViolation(line)).toBeNull();
    const parsed: unknown = JSON.parse(line);
    const keys = typeof parsed === 'object' && parsed !== null ? Object.keys(parsed) : [];
    expect(keys).toEqual(['adapter', 'duration_ms', 'error_class', 'event', 'source']);
  });

  it('is printed with each adapter: the formatter does not judge which adapter may have it', () => {
    for (const adapter of ['json-api', 'feed', 'page', 'rendered-page']) {
      expect(format({ ...MISSING, adapter }), adapter).toBe(
        `{"adapter":"${adapter}","error_class":"credential_missing","event":"source_failed","source":"src-tickets"}`,
      );
    }
  });

  it.effect('log writes the line through the LogSink service', () => {
    const sink = collectingSink();
    // A compile-time check as well: LogFields accepts the new class.
    const fields: LogFields = {
      event: 'source_failed',
      source: asSourceId('src-tickets'),
      adapter: 'json-api',
      error_class: 'credential_missing',
      duration_ms: 1,
    };
    const program = Effect.gen(function* () {
      yield* log(fields);
      expect(sink.lines).toEqual([
        '{"adapter":"json-api","duration_ms":1,"error_class":"credential_missing","event":"source_failed","source":"src-tickets"}',
      ]);
    });
    return Effect.provide(program, sink.layer);
  });

  it('every class of the list before 0015 is still printed', () => {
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
      expect(format({ ...MISSING, error_class: errorClass }), errorClass).toBe(
        `{"adapter":"json-api","error_class":"${errorClass}","event":"source_failed","source":"src-tickets"}`,
      );
    }
  });
});

describe('a class outside the list is still rejected (rule 7)', () => {
  const unknown: ReadonlyArray<readonly [label: string, value: unknown]> = [
    ['in another case', 'Credential_Missing'],
    ['all capitals', 'CREDENTIAL_MISSING'],
    ['with a hyphen', 'credential-missing'],
    ['with a space', 'credential missing'],
    ['without the separator', 'credentialmissing'],
    ['the words swapped', 'missing_credential'],
    ['a shorter form', 'credential'],
    ['another word', 'credential_absent'],
    ['the plural', 'credentials_missing'],
    ['a key, not a credential', 'key_missing'],
    ['an unauthorised answer', 'unauthorized'],
    ['with a trailing space', 'credential_missing '],
    ['with a leading space', ' credential_missing'],
    ['with a newline', 'credential_missing\n'],
    ['an array holding the class', ['credential_missing']],
    ['an object naming the class', { name: 'credential_missing' }],
    ['null', null],
  ];

  it.each(unknown)('rejects %s', (_label, value) => {
    expect(format({ ...MISSING, error_class: value })).toBe(REJECTED);
  });

  it('prints nothing of a rejected class that names a variable', () => {
    const line = format({ ...MISSING, error_class: 'credential_missing: SOURCE_KEY_1' });
    expect(line).toBe(REJECTED);
    expect(line).not.toContain('SOURCE_KEY');
  });
});

describe('no field can carry the names of a credential (rule 7)', () => {
  const extra: ReadonlyArray<readonly [label: string, key: string, value: unknown]> = [
    ['the variable name', 'credential_env', 'SOURCE_KEY_1'],
    ['the variable name, camelCase', 'credentialEnv', 'SOURCE_KEY_1'],
    ['the parameter name', 'credential_param', 'apikey'],
    ['a variable field', 'variable', 'SOURCE_KEY_1'],
    ['a parameter field', 'param', 'apikey'],
    ['the address', 'url', 'https://tickets.larkfield.example/api/v2/events'],
  ];
  it.each(extra)('credential_missing with %s is rejected', (_label, key, value) => {
    const line = format({ ...MISSING, [key]: value });
    expect(line).toBe(REJECTED);
    expect(line).not.toContain('SOURCE_KEY');
    expect(line).not.toContain('apikey');
  });

  it('a variable name in place of the source id is rejected', () => {
    expect(format({ ...MISSING, source: 'SOURCE_KEY_1' })).toBe(REJECTED);
  });

  it('error_class credential_missing is not allowed on other events', () => {
    for (const event of ['run_started', 'run_finished', 'log_rejected']) {
      expect(format({ event, error_class: 'credential_missing' }), event).toBe(REJECTED);
    }
  });

  it('source_failed with credential_missing still needs source and adapter', () => {
    const base = { event: 'source_failed', error_class: 'credential_missing' };
    expect(format({ ...base, adapter: 'json-api' })).toBe(REJECTED);
    expect(format({ ...base, source: 'src-tickets' })).toBe(REJECTED);
  });
});
