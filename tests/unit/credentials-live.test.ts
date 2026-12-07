// The live Credentials layer: docs/decisions/0015, rule 3 and acceptance criterion 7 (C22, C23),
// with two rules added after the review: only the four names SOURCE_KEY_1 to SOURCE_KEY_4 are
// ever read, and a value is at least 8 characters.
// It reads the process environment at the time of each call, not when the layer is built, and
// gives null for a variable that is unset, empty, or unusable: shorter than 8 or longer than 512
// characters, or holding anything but printable ASCII without spaces (0x21 to 0x7E). Any other
// name is null whatever the environment holds. A usable value comes back exactly as it is.
//
// Each test saves the variables it touches and restores them in a finally block (whatever they
// held before, so a real key in the developer's environment survives). The values are assembled
// at run time; none is a credential.
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';

import { CredentialsLive } from '../../src/layers/credentials-live.js';
import { Credentials } from '../../src/services/credentials.js';
import { inventToken } from '../support/config-checks.js';
import { SOURCE_KEY_NAMES } from '../support/source-keys.js';

// The same four names the workflow rule test pins (tests/tooling/workflows.source-keys.test.ts).
const KEY_NAMES = SOURCE_KEY_NAMES;
const NAME = 'SOURCE_KEY_1';
const OTHER = 'SOURCE_KEY_2';
const NEVER_SET = 'SOURCE_KEY_4';

/** Runs `body` with the named variables as they were before it, whatever it does to them. */
const withRestored = <A, E>(
  names: ReadonlyArray<string>,
  body: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const saved = new Map(names.map((name) => [name, process.env[name]] as const));
    const restore = Effect.sync(() => {
      for (const [name, value] of saved) {
        if (value === undefined) Reflect.deleteProperty(process.env, name);
        else process.env[name] = value;
      }
    });
    return Effect.ensuring(body, restore);
  });

const setVar = (name: string, value: string): Effect.Effect<void> =>
  Effect.sync(() => {
    process.env[name] = value;
  });

const unsetVar = (name: string): Effect.Effect<void> =>
  Effect.sync(() => {
    Reflect.deleteProperty(process.env, name);
  });

/** The live service's answer for `name`, from a layer built for this call. */
const getLive = (name: string): Effect.Effect<string | null> =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    return yield* credentials.get(name);
  }).pipe(Effect.provide(CredentialsLive));

/** The value with `value` set in NAME, read through the live layer. */
const answerFor = (value: string): Effect.Effect<string | null> =>
  withRestored([NAME], Effect.andThen(setVar(NAME, value), getLive(NAME)));

/** Every printable ASCII character but the space, in order: 0x21 to 0x7E, 94 characters. */
const PRINTABLE = Array.from({ length: 94 }, (_, i) => String.fromCharCode(0x21 + i)).join('');

const repeatTo = (text: string, length: number): string =>
  text.repeat(Math.ceil(length / text.length)).slice(0, length);

describe('the value is read at the time of the call (criterion 7)', () => {
  it.effect('one layer, built before the variable exists, follows every change', () => {
    const first = inventToken(1531, 32);
    const second = inventToken(1532, 32);
    const program = Effect.gen(function* () {
      const credentials = yield* Credentials;
      yield* unsetVar(NAME);
      expect(yield* credentials.get(NAME)).toBeNull();
      yield* setVar(NAME, first);
      expect(yield* credentials.get(NAME)).toBe(first);
      yield* setVar(NAME, second);
      expect(yield* credentials.get(NAME)).toBe(second);
      yield* unsetVar(NAME);
      expect(yield* credentials.get(NAME)).toBeNull();
      yield* setVar(NAME, first);
      expect(yield* credentials.get(NAME)).toBe(first);
    });
    return withRestored([NAME], Effect.provide(program, CredentialsLive));
  });

  it.effect('the same effect run twice reads the variable twice', () => {
    const first = inventToken(1533, 24);
    const second = inventToken(1534, 24);
    const program = Effect.gen(function* () {
      const credentials = yield* Credentials;
      const read = credentials.get(NAME);
      yield* setVar(NAME, first);
      expect(yield* read).toBe(first);
      yield* setVar(NAME, second);
      expect(yield* read).toBe(second);
    });
    return withRestored([NAME], Effect.provide(program, CredentialsLive));
  });

  it.effect('each of the four names gives its own variable', () => {
    const values = KEY_NAMES.map((_, index) => inventToken(1535 + index * 7, 20));
    return withRestored(
      KEY_NAMES,
      Effect.gen(function* () {
        for (const [index, name] of KEY_NAMES.entries()) yield* setVar(name, values[index] ?? '');
        for (const [index, name] of KEY_NAMES.entries()) {
          expect(yield* getLive(name)).toBe(values[index]);
        }
      }),
    );
  });

  it.effect('a variable that was never set is null', () => {
    return withRestored(
      [NEVER_SET],
      Effect.gen(function* () {
        yield* unsetVar(NEVER_SET);
        expect(yield* getLive(NEVER_SET)).toBeNull();
      }),
    );
  });

  it.effect('restores the variables it set to what they held before', () => {
    const before = inventToken(1544, 16);
    return withRestored(
      [NAME, OTHER],
      Effect.gen(function* () {
        yield* setVar(NAME, before);
        yield* answerFor(inventToken(1537, 16));
        expect(process.env[NAME]).toBe(before);
        yield* unsetVar(NAME);
        yield* answerFor(inventToken(1545, 16));
        expect(process.env[NAME]).toBeUndefined();
      }),
    );
  });
});

describe('only SOURCE_KEY_1 to SOURCE_KEY_4 are read (0015, added after the review)', () => {
  const others: ReadonlyArray<readonly [string, string]> = [
    ['a uniquely named variable', 'LARKFIELD_TEST_0015_LIVE_A'],
    ['the fifth number', 'SOURCE_KEY_5'],
    ['the number zero', 'SOURCE_KEY_0'],
    ['the number ten', 'SOURCE_KEY_10'],
    ['a leading zero', 'SOURCE_KEY_01'],
    ['no number', 'SOURCE_KEY_'],
    ['a trailing space', 'SOURCE_KEY_1 '],
    ['lower case', 'source_key_1'],
    ['mixed case', 'Source_Key_1'],
    ['a prefix', 'XSOURCE_KEY_1'],
  ];
  for (const [title, other] of others) {
    it.effect(`${title} is null whatever it holds`, () => {
      const value = inventToken(1546, 24);
      const kept = inventToken(1547, 24);
      return withRestored(
        [NAME, other],
        Effect.gen(function* () {
          yield* unsetVar(NAME);
          yield* setVar(other, value);
          expect(yield* getLive(other)).toBeNull();
          // A name close to a key name never reaches the key's variable either.
          yield* setVar(NAME, kept);
          expect(yield* getLive(other)).toBeNull();
          expect(yield* getLive(NAME)).toBe(kept);
        }),
      );
    });
  }
});

describe('a usable value comes back exactly as it is (criterion 7)', () => {
  const usable: ReadonlyArray<readonly [string, () => string]> = [
    ['exactly 8 letters and digits', () => inventToken(1548, 8)],
    ['exactly 8 punctuation characters', () => PRINTABLE.slice(0, 8)],
    ['letters and digits', () => inventToken(1538, 40)],
    ['every printable ASCII character but the space', () => PRINTABLE],
    ['exactly 512 printable characters', () => repeatTo(PRINTABLE, 512)],
    ['exactly 512 letters and digits', () => repeatTo(inventToken(1539, 64), 512)],
    ['quotes, a backslash and percent signs', () => `"${inventToken(1540, 8)}'\\%41%`],
    ['a value that looks like a query', () => `a=${inventToken(1541, 8)}&b=c+d`],
  ];
  for (const [name, make] of usable) {
    it.effect(`${name}`, () => {
      const value = make();
      return Effect.gen(function* () {
        const answer = yield* answerFor(value);
        expect(answer).toBe(value);
        expect(answer?.length).toBe(value.length);
      });
    });
  }

  it.effect('each printable character, at the end of an 8-character value', () => {
    const stem = inventToken(1549, 7);
    return Effect.gen(function* () {
      for (const character of PRINTABLE) {
        const value = `${stem}${character}`;
        expect(yield* answerFor(value)).toBe(value);
      }
    });
  });
});

describe('an unset, empty or unusable value is null (criterion 7, rule 3)', () => {
  const base = (): string => inventToken(1542, 24);
  const unusable: ReadonlyArray<readonly [string, () => string]> = [
    ['empty', () => ''],
    // At least 8 characters: 0015, added after the review.
    ...[1, 2, 3, 4, 5, 6, 7].map(
      (length) => [`${length} letters and digits`, () => inventToken(1550, length)] as const,
    ),
    ['7 punctuation characters', () => PRINTABLE.slice(0, 7)],
    ['513 printable characters', () => repeatTo(PRINTABLE, 513)],
    ['far longer than 512', () => repeatTo(PRINTABLE, 4096)],
    ['a space inside', () => `${base()} ${base()}`],
    ['a leading space', () => ` ${base()}`],
    ['a trailing space', () => `${base()} `],
    ['only a space', () => ' '],
    ['eight spaces', () => '        '],
    ['a tab', () => `${base()}\t`],
    ['a line feed', () => `${base()}\n`],
    ['a carriage return', () => `${base()}\r`],
    ['a control character', () => `${base()}\u0001${base()}`],
    ['an escape', () => `\u001b${base()}`],
    ['a DEL', () => `${base()}\u007f`],
    ['a C1 control', () => `${base()}\u0085`],
    ['a no-break space', () => `${base()} ${base()}`],
    ['a letter outside ASCII', () => `${base()}é`],
    ['a character outside the BMP', () => `${base()}\u{1F511}`],
    ['a full-width letter', () => `${base()}ａ`],
    ['512 characters with one outside ASCII', () => `${repeatTo(PRINTABLE, 511)}é`],
  ];
  for (const [name, make] of unusable) {
    it.effect(`${name}`, () => {
      const value = make();
      return Effect.gen(function* () {
        expect(yield* answerFor(value)).toBeNull();
      });
    });
  }

  it.effect('a variable emptied after holding a value is null again', () => {
    const value = inventToken(1543, 24);
    const program = Effect.gen(function* () {
      const credentials = yield* Credentials;
      yield* setVar(NAME, value);
      expect(yield* credentials.get(NAME)).toBe(value);
      yield* setVar(NAME, '');
      expect(yield* credentials.get(NAME)).toBeNull();
    });
    return withRestored([NAME], Effect.provide(program, CredentialsLive));
  });
});
