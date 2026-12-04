// Allow-listed logger, the effectful `log` and its `LogSink` service (C16, spec §3.4).
// Target: docs/decisions/0002-allow-listed-logger.md, acceptance criterion 6.
// The sink is a test Layer that collects lines in memory. Every value below is invented.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Exit, Layer } from 'effect';

import { formatLogLine, log, LogSink, type LogFields } from '../../src/services/logger.js';
import { asSourceId } from '../support/config-checks.js';

const REJECTED = '{"event":"log_rejected"}';

const ADDRESS = 'https://news.harborvale.example/feed.xml';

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

// Values that break the rules, cast past the type checker as a caller with a bug would.
function broken(value: unknown): LogFields {
  return value as LogFields;
}

function explode(): never {
  throw new Error('Mara Quillfeather at https://desk.harborvale.example/');
}

function throwingEvent(): object {
  return Object.defineProperty({}, 'event', { get: explode, enumerable: true });
}

function sourceFailed(): LogFields {
  return {
    event: 'source_failed',
    source: asSourceId('src-001'),
    adapter: 'feed',
    error_class: 'timeout',
    duration_ms: 412,
  };
}

const RUN_FINISHED: LogFields = {
  event: 'run_finished',
  sources: 3,
  failed: 1,
  items: 20,
  matched: 2,
  stored: 2,
  duration_ms: 900,
};

describe('log writes through the LogSink service (criterion 6)', () => {
  it.effect('writes one line, equal to formatLogLine of the same fields', () => {
    const sink = collectingSink();
    const fields = sourceFailed();
    const program = Effect.gen(function* () {
      yield* log(fields);
      expect(sink.lines).toEqual([formatLogLine(fields)]);
      expect(sink.lines).toEqual([
        '{"adapter":"feed","duration_ms":412,"error_class":"timeout","event":"source_failed","source":"src-001"}',
      ]);
    });
    return Effect.provide(program, sink.layer);
  });

  it.effect('writes exactly one line per call, in call order', () => {
    const sink = collectingSink();
    const started: LogFields = { event: 'run_started', sources: 3 };
    const failed = sourceFailed();
    const program = Effect.gen(function* () {
      yield* log(started);
      yield* log(failed);
      yield* log(RUN_FINISHED);
      expect(sink.lines).toEqual([
        formatLogLine(started),
        formatLogLine(failed),
        formatLogLine(RUN_FINISHED),
      ]);
      expect(sink.lines).toEqual([
        '{"event":"run_started","sources":3}',
        '{"adapter":"feed","duration_ms":412,"error_class":"timeout","event":"source_failed","source":"src-001"}',
        '{"duration_ms":900,"event":"run_finished","failed":1,"items":20,"matched":2,"sources":3,"stored":2}',
      ]);
    });
    return Effect.provide(program, sink.layer);
  });

  it.effect('writes nothing until the effect runs, then one line for each run', () => {
    const sink = collectingSink();
    const program = Effect.gen(function* () {
      const effect = log(RUN_FINISHED);
      expect(sink.lines).toEqual([]);
      yield* effect;
      expect(sink.lines).toHaveLength(1);
      yield* effect;
      expect(sink.lines).toEqual([formatLogLine(RUN_FINISHED), formatLogLine(RUN_FINISHED)]);
    });
    return Effect.provide(program, sink.layer);
  });

  it.effect('writes the same line for the same fields on every call', () => {
    const sink = collectingSink();
    const program = Effect.gen(function* () {
      yield* log({ event: 'run_finished', sources: 2 });
      yield* log({ sources: 2, event: 'run_finished' });
      expect(sink.lines).toEqual([
        '{"event":"run_finished","sources":2}',
        '{"event":"run_finished","sources":2}',
      ]);
    });
    return Effect.provide(program, sink.layer);
  });

  it.effect('writes the rejected line for a broken value cast past the type checker', () => {
    const sink = collectingSink();
    const value = broken({ event: 'run_started', title: 'Lantern Walk at Harborvale Pier' });
    const program = Effect.gen(function* () {
      yield* log(value);
      expect(sink.lines).toEqual([REJECTED]);
      expect(sink.lines).toEqual([formatLogLine(value)]);
      expect(sink.lines.join('\n')).not.toContain('Harborvale');
    });
    return Effect.provide(program, sink.layer);
  });

  const brokenValues: ReadonlyArray<readonly [name: string, make: () => LogFields]> = [
    ['null', () => broken(null)],
    ['a string', () => broken('Mara Quillfeather')],
    ['an address as source', () => broken({ ...sourceFailed(), source: ADDRESS })],
    ['a missing required field', () => broken({ event: 'source_failed', adapter: 'feed' })],
    ['a field of another event', () => broken({ event: 'run_started', items: 4 })],
    ['a count out of range', () => broken({ event: 'run_finished', items: -1 })],
    ['an unknown key', () => broken({ event: 'run_started', note: 'Pier Cleanup' })],
    ['a removed event', () => broken({ event: 'source_done', outcome: 'fetched' })],
    ['a class instance', () => broken(new Date(0))],
    ['a getter that throws', () => broken(throwingEvent())],
  ];

  for (const [name, make] of brokenValues) {
    it.effect(`never fails, and writes the rejected line, for ${name}`, () => {
      const sink = collectingSink();
      const program = Effect.gen(function* () {
        const exit = yield* Effect.exit(log(make()));
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(sink.lines).toEqual([REJECTED]);
        expect(sink.lines.join('\n')).not.toMatch(/Harborvale|Quillfeather|Pier/);
      });
      return Effect.provide(program, sink.layer);
    });
  }
});
