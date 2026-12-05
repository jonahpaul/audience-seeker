// The production log sink (docs/decisions/0007, "Entry point"; contract C16).
//
// Writes each line the logger formats to standard output, followed by a newline. Standard
// output is the workflow's public log, and this is the only code that writes to it. The line is
// already the logger's allow-listed text (src/services/logger.ts); nothing else is added.
import { Effect, Layer } from 'effect';

import { LogSink } from '../services/logger.js';

/** A LogSink that writes each line to standard output. */
export const LogStdout: Layer.Layer<LogSink> = Layer.succeed(LogSink, {
  write: (line) =>
    Effect.sync(() => {
      process.stdout.write(`${line}\n`);
    }),
});
