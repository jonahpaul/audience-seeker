// The alerts file, state/alerts.json (docs/decisions/0026, part A; contracts C13 and C14).
//
// The alerts that are due on the run's day, as alertsFor (docs/decisions/0025) gives them, for the
// delivery step of the collection workflow to send. The run writes this file and never reads what
// it holds, so there is no decoder: a stored file is only compared, byte for byte, with the new
// text (docs/decisions/0021, rule 10).
//
// Pure: no IO, no clock, no environment access.
import { encodeCanonical } from './canonical.js';

/** One alert as alertsFor gives it (src/notify/alerts.ts); only these fields are written. */
export interface AlertEntry {
  readonly key: string;
  readonly kind: string;
  readonly eventId: string;
  readonly day: string;
  readonly title: string;
  readonly body: string;
}

const FILE_VERSION = 1;

/** The most alerts the file holds; the delivery script refuses a file with more (0026, rule 2). */
export const MAX_ALERTS = 200;
/** The longest body written, in UTF-16 code units: the delivery script refuses a longer one. */
export const MAX_BODY_LENGTH = 60_000;

/**
 * The alerts the file may hold (0026, "Added after the review (part A)"): an alert whose body is
 * over 60,000 characters is left out, and of the rest the first 200 are kept, in the order given.
 * So the run never writes a file the delivery script refuses whole.
 */
export const writableAlerts = <A extends AlertEntry>(alerts: ReadonlyArray<A>): ReadonlyArray<A> =>
  alerts.filter((alert) => alert.body.length <= MAX_BODY_LENGTH).slice(0, MAX_ALERTS);

/**
 * The canonical text of the alerts file: version 1, the alerts in the order given. The caller
 * bounds them first with writableAlerts.
 */
export const encodeAlertsFile = (alerts: ReadonlyArray<AlertEntry>): string =>
  encodeCanonical({
    alerts: alerts.map((alert) => ({
      body: alert.body,
      day: alert.day,
      event_id: alert.eventId,
      key: alert.key,
      kind: alert.kind,
      title: alert.title,
    })),
    version: FILE_VERSION,
  });
