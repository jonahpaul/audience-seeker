// The entry point (docs/decisions/0007, "Entry point"; contracts C14, C16).
//
// `program` runs one collection over the private checkout at `root` and gives the process exit
// code: 0 when the run finished, whatever happened to single sources; 2 for a configuration
// failure, the root included; 3 for a storage failure; 4 for anything else. It never fails.
//
// Standard output and standard error are public logs. Only the logger's lines go to standard
// output, through the LogSink, and nothing goes to standard error. A failure is told by the
// exit code alone: a defect's message is never read, because it can hold fetched or configured
// text, and a defect in the log sink is dropped so that it cannot stop the run.
//
// When the file is run directly it reads CIVIC_PRIVATE_DIR, CIVIC_DRY_RUN and its arguments,
// runs `program` with the production fetcher and a sink that writes to standard output, and
// exits with the code. Importing it starts nothing.
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import { Cause, Effect, Layer } from 'effect';

import { FetcherLive } from './layers/fetcher-live.js';
import { LogStdout } from './layers/log-stdout.js';
import { StoreDryRun, StoreLive } from './layers/store-live.js';
import { run, type RunFailure } from './pipeline/run.js';
import type { Fetcher } from './services/fetcher.js';
import { LogSink } from './services/logger.js';
import type { Store } from './services/store.js';

export interface MainOptions {
  readonly root: string | undefined; // the private checkout; from CIVIC_PRIVATE_DIR
  readonly dryRun: boolean; // from the --dry-run argument or CIVIC_DRY_RUN=1
}

const EXIT_FINISHED = 0;
const EXIT_CONFIG = 2;
const EXIT_STORAGE = 3;
const EXIT_INTERNAL = 4;

const CODES: Readonly<Record<RunFailure['errorClass'], number>> = {
  config: EXIT_CONFIG,
  storage: EXIT_STORAGE,
  internal: EXIT_INTERNAL,
};

/** True when `root` is an absolute path to an existing folder. A relative path is refused. */
const isUsableRoot = (root: string | undefined): root is string => {
  if (root === undefined || root === '' || !isAbsolute(root)) return false;
  try {
    return statSync(root).isDirectory();
  } catch {
    return false; // the system message names the path, so it is not kept
  }
};

/** The exit code of a failed run. Anything but a RunFailure alone is a defect: 4. */
const codeOf = (cause: Cause.Cause<RunFailure>): number => {
  if (Cause.hasDies(cause) || Cause.hasInterrupts(cause)) return EXIT_INTERNAL;
  const found = Cause.findErrorOption(cause);
  return found._tag === 'Some' ? CODES[found.value.errorClass] : EXIT_INTERNAL;
};

/**
 * Runs one collection with the given store and gives the exit code. Never fails. `program`
 * calls it with the store it builds; tests use it to supply their own.
 */
export const programWith = (
  options: MainOptions,
  storeLayer: Layer.Layer<Store>,
): Effect.Effect<number, never, Fetcher | LogSink> => {
  const collect = Effect.gen(function* () {
    if (!(yield* Effect.sync(() => isUsableRoot(options.root)))) return EXIT_CONFIG;
    const sink = yield* LogSink;
    // A sink that dies loses its line; the run goes on.
    const quiet = {
      write: (line: string) => sink.write(line).pipe(Effect.catchDefect(() => Effect.void)),
    };
    return yield* run.pipe(
      Effect.provide(storeLayer),
      Effect.provideService(LogSink, quiet),
      Effect.matchCause({ onSuccess: () => EXIT_FINISHED, onFailure: codeOf }),
    );
  });
  return collect.pipe(
    Effect.matchCause({ onSuccess: (code) => code, onFailure: () => EXIT_INTERNAL }),
  );
};

/** Runs one collection over `options.root` and gives the exit code. Never fails. */
export const program = (options: MainOptions): Effect.Effect<number, never, Fetcher | LogSink> => {
  // An unusable root is refused by programWith before the store is used.
  const root = options.root ?? '';
  return programWith(options, options.dryRun ? StoreDryRun(root) : StoreLive(root));
};

// ---------------------------------------------------------------------------------------
// Run directly
// ---------------------------------------------------------------------------------------

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The options from the arguments and the environment, or null when they cannot be used: an
 * argument other than `--dry-run`, or a CIVIC_DRY_RUN other than unset, empty, `0` or `1`.
 * An unknown value is refused rather than read as a real run.
 */
const optionsFrom = (args: ReadonlyArray<string>, env: Environment): MainOptions | null => {
  let dryRun = false;
  for (const arg of args) {
    if (arg !== '--dry-run') return null;
    dryRun = true;
  }
  const flag = env['CIVIC_DRY_RUN'];
  if (flag === '1') dryRun = true;
  else if (flag !== undefined && flag !== '' && flag !== '0') return null;
  return { root: env['CIVIC_PRIVATE_DIR'], dryRun };
};

/** Exits with `code` once standard output has taken every line written before it. */
const exitWith = (code: number): void => {
  process.exitCode = code;
  process.stdout.write('', () => process.exit(code));
};

const runDirectly = async (): Promise<number> => {
  const options = optionsFrom(process.argv.slice(2), process.env);
  if (options === null) return EXIT_CONFIG;
  const layer = Layer.mergeAll(FetcherLive, LogStdout);
  return await Effect.runPromise(program(options).pipe(Effect.provide(layer)));
};

if (import.meta.main) {
  // Nothing may reach standard error: an error that escapes everything above ends the process
  // with code 4 and its message unread. A failed write to standard output loses lines only.
  process.on('uncaughtException', () => process.exit(EXIT_INTERNAL));
  process.on('unhandledRejection', () => process.exit(EXIT_INTERNAL));
  process.stdout.on('error', () => undefined);
  runDirectly().then(exitWith, () => exitWith(EXIT_INTERNAL));
}
