// The production credentials service (docs/decisions/0015, rule 3 and criterion 7; contracts C22,
// C23).
//
// Reads the process environment at the time of each call, never when the layer is built, so a
// value is held no longer than the one request that needs it. Besides src/main.ts, this is the
// one module in src/ that reads the process environment (a tooling test holds this).
//
// Only four names are ever read: SOURCE_KEY_1 to SOURCE_KEY_4 (docs/decisions/0015, "Added after
// the review"). Any other name is null whatever the environment holds, so a configuration that
// names another variable can send nothing. A value is usable only when it is 8 to 512 characters
// of printable ASCII without spaces (0x21 to 0x7E). Anything else, like an unset or empty
// variable, is null: the source then fails with `credential_missing` and makes no request.
// Nothing here logs, throws or keeps a value.
import { Effect, Layer } from 'effect';

import { Credentials, MIN_CREDENTIAL_LENGTH } from '../services/credentials.js';

/** The only names whose values are given. */
const KEY_NAMES: ReadonlySet<string> = new Set([
  'SOURCE_KEY_1',
  'SOURCE_KEY_2',
  'SOURCE_KEY_3',
  'SOURCE_KEY_4',
]);

/** The longest usable value, in characters. */
const MAX_VALUE_LENGTH = 512;

/** One or more printable ASCII characters, the space excluded. */
const USABLE_VALUE = /^[\x21-\x7e]+$/;

/** The value of the named variable when it is usable, else null. */
const readValue = (name: string): string | null => {
  if (!KEY_NAMES.has(name)) return null;
  const env = process.env;
  const value = Object.hasOwn(env, name) ? env[name] : undefined;
  if (typeof value !== 'string') return null;
  if (value.length < MIN_CREDENTIAL_LENGTH || value.length > MAX_VALUE_LENGTH) return null;
  if (!USABLE_VALUE.test(value)) return null;
  return value;
};

export const CredentialsLive: Layer.Layer<Credentials> = Layer.succeed(Credentials, {
  get: (name) => Effect.sync(() => readValue(name)),
});
