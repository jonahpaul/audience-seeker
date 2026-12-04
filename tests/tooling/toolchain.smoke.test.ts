// Compatibility smoke test (spec §2.1): proves that the pinned test runner, Effect,
// the Effect test helpers and fast-check work together before any feature is built.
import { describe, expect, it, layer } from '@effect/vitest';
import { Clock, Context, Effect, Fiber, Layer } from 'effect';
import { TestClock } from 'effect/testing';
import fc from 'fast-check';

import { pbtParams, pbtRuns, pbtSeed } from '../support/pbt.js';

class Greeter extends Context.Service<Greeter, { readonly greet: (name: string) => string }>()(
  'test/Greeter',
) {}

const GreeterTest = Layer.succeed(Greeter, { greet: (name) => `hello, ${name}` });

describe('toolchain smoke', () => {
  it.effect('runs an Effect program', () =>
    Effect.gen(function* () {
      const value = yield* Effect.succeed(20).pipe(Effect.map((n) => n + 22));
      expect(value).toBe(42);
    }),
  );

  layer(GreeterTest)('with a test Layer', (it) => {
    it.effect('provides the service to the program', () =>
      Effect.gen(function* () {
        const greeter = yield* Greeter;
        expect(greeter.greet('Mara')).toBe('hello, Mara');
      }),
    );
  });

  it.effect('controls time with the TestClock', () =>
    Effect.gen(function* () {
      const before = yield* Clock.currentTimeMillis;
      let finished = false;
      const fiber = yield* Effect.gen(function* () {
        yield* Effect.sleep('30 minutes');
        finished = true;
      }).pipe(Effect.forkChild);

      yield* TestClock.adjust('29 minutes');
      expect(finished).toBe(false);

      yield* TestClock.adjust('1 minute');
      yield* Fiber.join(fiber);
      expect(finished).toBe(true);

      const after = yield* Clock.currentTimeMillis;
      expect(after - before).toBe(30 * 60 * 1000);
    }),
  );

  it('runs a seeded property and generates the same values for the same seed', () => {
    const params = pbtParams();
    fc.assert(
      fc.property(fc.array(fc.integer()), (xs) => {
        const sorted = [...xs].sort((a, b) => a - b);
        expect(sorted).toHaveLength(xs.length);
        for (let i = 1; i < sorted.length; i++) {
          expect(sorted[i - 1]!).toBeLessThanOrEqual(sorted[i]!);
        }
      }),
      params,
    );

    const sample = () => fc.sample(fc.array(fc.integer()), { seed: pbtSeed(), numRuns: 20 });
    expect(sample()).toEqual(sample());
    expect(pbtRuns()).toBeGreaterThan(0);
  });
});
