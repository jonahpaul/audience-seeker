// The credentials service (docs/decisions/0015, rules 1 and 3; contracts C22, C23).
//
// Gives the value of the environment variable a keyed json-api source names. Configuration holds
// only the variable's name; the value exists in the process environment and in the one request
// the fetcher makes with it, and nowhere else. The production layer is in
// src/layers/credentials-live.ts; tests provide their own. The run treats this service as
// optional: it looks it up only when it meets a selected source that names a credential, so a
// run that reads none does not need one.
import type { Effect } from 'effect';
import { Context } from 'effect';

/**
 * The shortest value that is ever used (docs/decisions/0015, "Added after the review"). A shorter
 * one would be "repeated" by almost every answer; the live layer gives null for it, and the run
 * treats one from any service as missing.
 */
export const MIN_CREDENTIAL_LENGTH = 8;

export class Credentials extends Context.Service<
  Credentials,
  {
    /** The value of the named environment variable; null when it is unset or unusable. */
    readonly get: (name: string) => Effect.Effect<string | null>;
  }
>()('services/Credentials') {}
