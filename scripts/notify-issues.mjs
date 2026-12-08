#!/usr/bin/env node
// Sends the alerts that are due as issues in the private repository (docs/decisions/0026, part B).
//
// The run writes `state/alerts.json` in the private checkout; this script, run by its own step of
// the collection workflow after the publish step, opens one issue for each alert that has none
// yet. The token is held by that step alone, which runs this one file and Node's own modules: no
// import from the project or from installed packages, no command, no file written.
//
//   node scripts/notify-issues.mjs FOLDER
//
// It reads NOTIFIER_TOKEN, PRIVATE_REPO and CIVIC_DRY_RUN and no other variable, and prints one
// line of JSON: `"event":"alerts"`, the result word, the counts and the failing HTTP status. Never
// a title, a body, a key, an event id, the repository's name, the token, an answer or an error's
// text (C16). Exit 0 for ok, dry_run, no_file and no_token; 1 for the rest. An error that escapes
// `deliver`, or a Node older than 20, prints the same line with `crashed` and every count zero.
import { constants, realpathSync } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const API = 'https://api.github.com';
const CLIENT = 'alerts-notifier';
const API_VERSION = '2022-11-28';
const LIMIT_MS = 20_000;

const MAX_BYTES = 1_048_576;
const MAX_ALERTS = 200;
const MAX_BODY = 60_000;
const MAX_SENDS = 5;
const PER_PAGE = 100;
const MAX_PAGES = 5;
const DAY_MS = 86_400_000;
const DAYS_BEFORE = 3;
const DAYS_AFTER = 1;
const LISTING_DAYS = 7;

const FILE_KEYS = ['alerts', 'version'];
const ALERT_KEYS = ['body', 'day', 'event_id', 'key', 'kind', 'title'];
const KEY_FORM = /^alert-[0-9a-f]{24}$/;
const DAY_FORM = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const MONTH_FORM = /^([0-9]{4})-([0-9]{2}), day unknown$/;
const OWNER_FORM = /^[A-Za-z0-9-]{1,39}$/;
const NAME_FORM = /^[A-Za-z0-9._-]{1,100}$/;

/** 0025, rule 8: the title's word for each kind. */
const TITLE_WORDS = new Map([
  ['actionable', 'Open to attend'],
  ['cancelled', 'Cancelled'],
  ['postponed', 'Postponed'],
  ['moved', 'Changed'],
]);

const SUCCESS = new Set(['ok', 'dry_run', 'no_file', 'no_token']);
const OLDEST_NODE = 20;

// ---------------------------------------------------------------------------------------------
// The result.

/**
 * @typedef {'ok' | 'dry_run' | 'no_file' | 'no_token' | 'invalid_file' | 'invalid_repo'
 *   | 'list_failed' | 'send_failed' | 'crashed'} Result
 * @typedef {{ result: Result, due: number, already: number, sent: number, deferred: number,
 *   stale: number, status: number | null }} Outcome
 * @typedef {{ due: number, already: number, sent: number, deferred: number, stale: number,
 *   status: number | null }} Counts
 */

/** @returns {Counts} */
const zero = () => ({ due: 0, already: 0, sent: 0, deferred: 0, stale: 0, status: null });

/**
 * Only the result word, the counts and the status: nothing else may leave this script.
 * @param {Result} result
 * @param {Counts} counts
 * @returns {Outcome}
 */
const outcome = (result, counts) => ({
  result,
  due: counts.due,
  already: counts.already,
  sent: counts.sent,
  deferred: counts.deferred,
  stale: counts.stale,
  status: counts.status,
});

// ---------------------------------------------------------------------------------------------
// Dates.

/** @param {number} year */
const isLeap = (year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** @param {number} year @param {number} month */
const daysIn = (year, month) => {
  if (month === 2) return isLeap(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
};

/** @param {number} year @param {number} month */
const isRealMonth = (year, month) => year >= 1 && month >= 1 && month <= 12;

/**
 * The day number (days since 1970-01-01) of a real 'YYYY-MM-DD', or null.
 * @param {unknown} text
 * @returns {number | null}
 */
const dayNumber = (text) => {
  if (typeof text !== 'string') return null;
  const match = DAY_FORM.exec(text);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isRealMonth(year, month) || day < 1 || day > daysIn(year, month)) return null;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return Math.floor(date.getTime() / DAY_MS);
};

/**
 * 0025, rule 8: the event's date as the dashboard writes it, in one of its three forms.
 * @param {string} text
 */
const isTitleDate = (text) => {
  if (text === 'date unknown') return true;
  if (dayNumber(text) !== null) return true;
  const month = MONTH_FORM.exec(text);
  return month !== null && isRealMonth(Number(month[1]), Number(month[2]));
};

// ---------------------------------------------------------------------------------------------
// The file (rule 2): checked whole before anything is done with it.

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {Record<string, unknown>} value @param {ReadonlyArray<string>} keys */
const hasExactly = (value, keys) => {
  const own = Object.keys(value).sort();
  return own.length === keys.length && own.every((key, index) => key === keys[index]);
};

/**
 * @typedef {{ key: string, day: number, title: string, body: string }} Alert
 */

/**
 * One stored alert, or null when anything about it is wrong.
 * @param {unknown} value
 * @returns {Alert | null}
 */
const alertOf = (value) => {
  if (!isRecord(value) || !hasExactly(value, ALERT_KEYS)) return null;
  const { body, day, event_id: eventId, key, kind, title } = value;
  if (typeof key !== 'string' || !KEY_FORM.test(key)) return null;
  if (typeof eventId !== 'string') return null;
  const dayNo = dayNumber(day);
  if (dayNo === null) return null;
  const word = typeof kind === 'string' ? TITLE_WORDS.get(kind) : undefined;
  if (word === undefined || typeof title !== 'string') return null;
  const prefix = `${word}: `;
  if (!title.startsWith(prefix) || !isTitleDate(title.slice(prefix.length))) return null;
  if (typeof body !== 'string' || body.length > MAX_BODY || !body.includes(key)) return null;
  return { key, day: dayNo, title, body };
};

/**
 * The alerts of the file's text, in the file's order, or null when the file is not valid.
 * @param {unknown} parsed
 * @returns {Array<Alert> | null}
 */
const alertsOf = (parsed) => {
  if (!isRecord(parsed) || !hasExactly(parsed, FILE_KEYS) || parsed.version !== 1) return null;
  const list = parsed.alerts;
  if (!Array.isArray(list) || list.length > MAX_ALERTS) return null;
  const alerts = [];
  const keys = new Set();
  for (const item of list) {
    const alert = alertOf(item);
    if (alert === null || keys.has(alert.key)) return null;
    keys.add(alert.key);
    alerts.push(alert);
  }
  return alerts;
};

/** @param {unknown} error */
const codeOf = (error) => (isRecord(error) && typeof error.code === 'string' ? error.code : '');

/**
 * The file's bytes: 'missing' when it is not there, null when it is not a regular file of at
 * most MAX_BYTES. A link is refused, at the path and again when it is opened. An error of the
 * file system (one with a code) makes the file invalid; any other error is not the file's fault
 * and escapes, so the command says `crashed`.
 * @param {string} path
 * @returns {Promise<Uint8Array | 'missing' | null>}
 */
const readAlertsFile = async (path) => {
  try {
    return await readChecked(path);
  } catch (error) {
    const code = codeOf(error);
    if (code === '') throw error;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : null;
  }
};

/**
 * @param {string} path
 * @returns {Promise<Uint8Array | null>}
 */
const readChecked = async (path) => {
  const entry = await lstat(path);
  if (!entry.isFile() || entry.size > MAX_BYTES) return null;
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(path, flags);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > MAX_BYTES) return null;
    if (opened.ino !== entry.ino || opened.dev !== entry.dev) return null;
    const buffer = new Uint8Array(MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length > MAX_BYTES ? null : buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
};

/**
 * @param {Uint8Array} bytes
 * @returns {Array<Alert> | null}
 */
const parseAlerts = (bytes) => {
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  return alertsOf(parsed);
};

// ---------------------------------------------------------------------------------------------
// Requests (rule 6).

/** @param {string} repo */
const isRepository = (repo) => {
  if (typeof repo !== 'string') return false;
  const parts = repo.split('/');
  if (parts.length !== 2) return false;
  const [owner = '', name = ''] = parts;
  return OWNER_FORM.test(owner) && NAME_FORM.test(name) && name !== '.' && name !== '..';
};

/**
 * @param {string} token
 * @param {boolean} hasBody
 */
const headersFor = (token, hasBody) => {
  /** @type {Record<string, string>} */
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'user-agent': CLIENT,
    'x-github-api-version': API_VERSION,
  };
  if (hasBody) headers['content-type'] = 'application/json';
  return headers;
};

/** @param {unknown} response @returns {response is Response} */
const isResponse = (response) => {
  return (
    isRecord(response) &&
    typeof response.status === 'number' &&
    typeof Reflect.get(response, 'text') === 'function'
  );
};

/**
 * The service's word for more: the answer's Link header names a next page. Only the word is
 * used; the next address is always built here, never taken from the header.
 * @param {Response} response
 */
const namesNext = (response) => {
  const link = response.headers?.get('link') ?? '';
  return link.split(',').some((part) => {
    const rel = /;\s*rel\s*=\s*"?([^";]*)"?/i.exec(part)?.[1] ?? '';
    return rel.toLowerCase().split(/\s+/).includes('next');
  });
};

/** @param {number} status */
const isSuccess = (status) => status >= 200 && status <= 299;

/**
 * Lets go of an answer's body that is not read.
 * @param {Response} response
 */
const discard = async (response) => {
  try {
    await response.body?.cancel();
  } catch {
    // Nothing to do: the answer is not used.
  }
};

/**
 * @typedef {{ ok: true, status: number, response: Response }
 *   | { ok: false, status: number | null }} Answer
 */

/**
 * One request; nothing is retried, and a redirect is an error.
 * @param {typeof fetch} fetcher
 * @param {string} address
 * @param {string} token
 * @param {'GET' | 'POST'} method
 * @param {string | undefined} body
 * @returns {Promise<Answer>}
 */
const request = async (fetcher, address, token, method, body) => {
  /** @type {RequestInit} */
  const init = {
    method,
    headers: headersFor(token, body !== undefined),
    redirect: 'error',
    signal: AbortSignal.timeout(LIMIT_MS),
  };
  if (body !== undefined) init.body = body;
  let response;
  try {
    response = await fetcher(address, init);
  } catch {
    return { ok: false, status: null };
  }
  if (!isResponse(response)) return { ok: false, status: null };
  if (!isSuccess(response.status)) {
    await discard(response);
    return { ok: false, status: response.status };
  }
  return { ok: true, status: response.status, response };
};

/**
 * Rule 4: the bodies of the repository's issues changed in the last seven days, open and closed,
 * or the status of the failure (null when there is none to give).
 * @param {typeof fetch} fetcher
 * @param {string} issues
 * @param {string} token
 * @param {number} now
 * @returns {Promise<{ ok: true, bodies: Array<string> } | { ok: false, status: number | null }>}
 */
const listBodies = async (fetcher, issues, token, now) => {
  const since = new Date(now - LISTING_DAYS * DAY_MS).toISOString();
  /** @type {Array<string>} */
  const bodies = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const query = new URLSearchParams({
      state: 'all',
      since,
      per_page: String(PER_PAGE),
      page: String(page),
    });
    const answer = await request(fetcher, `${issues}?${query.toString()}`, token, 'GET', undefined);
    if (!answer.ok) return { ok: false, status: answer.status };
    let items;
    try {
      items = JSON.parse(await answer.response.text());
    } catch {
      return { ok: false, status: answer.status };
    }
    if (!Array.isArray(items)) return { ok: false, status: answer.status };
    for (const item of items) {
      if (isRecord(item) && typeof item.body === 'string') bodies.push(item.body);
    }
    if (items.length < PER_PAGE && !namesNext(answer.response)) return { ok: true, bodies };
  }
  // The fifth page has a next one: the listing cannot show what was sent.
  return { ok: false, status: null };
};

// ---------------------------------------------------------------------------------------------
// Delivery.

/**
 * @param {{ folder: string, token: string, repo: string, dryRun: boolean, now: number,
 *   fetch: typeof fetch }} input
 * @returns {Promise<Outcome>}
 */
export const deliver = async (input) => {
  const counts = zero();
  // Rule 1, in order, each before any request.
  if (input.dryRun !== false) return outcome('dry_run', counts);
  const folder = input.folder;
  if (typeof folder !== 'string' || folder === '') return outcome('invalid_file', counts);
  const bytes = await readAlertsFile(join(folder, 'state', 'alerts.json'));
  if (bytes === 'missing') return outcome('no_file', counts);
  if (bytes === null) return outcome('invalid_file', counts);
  const alerts = parseAlerts(bytes);
  if (alerts === null) return outcome('invalid_file', counts);

  // Rule 3: from three days before the day of `now` (UTC) to the day after it.
  const today = Math.floor(input.now / DAY_MS);
  const isFresh = (/** @type {Alert} */ alert) =>
    alert.day >= today - DAYS_BEFORE && alert.day <= today + DAYS_AFTER;
  const due = alerts.filter(isFresh);
  counts.stale = alerts.length - due.length;
  counts.due = due.length;
  if (due.length === 0) return outcome('ok', counts);

  const token = input.token;
  if (typeof token !== 'string' || token === '') return outcome('no_token', counts);
  if (!isRepository(input.repo)) return outcome('invalid_repo', counts);
  const issues = `${API}/repos/${input.repo}/issues`;

  // Rule 4: an alert is sent when an issue's body holds its key.
  const listing = await listBodies(input.fetch, issues, token, input.now);
  if (!listing.ok) {
    counts.status = listing.status;
    return outcome('list_failed', counts);
  }
  const waiting = due.filter((alert) => !listing.bodies.some((body) => body.includes(alert.key)));
  counts.already = due.length - waiting.length;
  const batch = waiting.slice(0, MAX_SENDS);
  counts.deferred = waiting.length - batch.length;

  // Rule 5: in the file's order; the first failure stops the run.
  for (const alert of batch) {
    // A lone surrogate becomes U+FFFD, so the service never refuses the text itself.
    const body = JSON.stringify({ title: alert.title, body: alert.body.toWellFormed() });
    const answer = await request(input.fetch, issues, token, 'POST', body);
    if (!answer.ok) {
      counts.status = answer.status;
      return outcome('send_failed', counts);
    }
    await discard(answer.response);
    counts.sent += 1;
  }
  return outcome('ok', counts);
};

// ---------------------------------------------------------------------------------------------
// The command.

/** @param {Outcome} result */
const lineOf = (result) => `${JSON.stringify({ event: 'alerts', ...result })}\n`;

/**
 * True when this file is the one Node was asked to run, not a module loaded by another. The
 * plain comparison comes first, so that a fault of the file system cannot hide the command.
 */
const isEntry = () => {
  const entry = process.argv[1];
  if (typeof entry !== 'string' || entry === '') return false;
  try {
    if (pathToFileURL(entry).href === import.meta.url) return true;
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

const command = async () => {
  let done = false;
  /** @param {Outcome} result */
  const finish = (result) => {
    if (done) return;
    done = true;
    process.stdout.write(lineOf(result));
    process.exitCode = SUCCESS.has(result.result) ? 0 : 1;
  };
  // Anything that escapes `deliver` prints the same one line, never its text.
  const crashed = () => finish(outcome('crashed', zero()));
  const unexpected = () => {
    crashed();
    process.exit(1);
  };
  process.on('uncaughtException', unexpected);
  process.on('unhandledRejection', unexpected);
  const major = Number((process.versions.node ?? '').split('.')[0]);
  if (!(major >= OLDEST_NODE)) {
    crashed();
    return;
  }
  try {
    const { NOTIFIER_TOKEN, PRIVATE_REPO, CIVIC_DRY_RUN } = process.env;
    const dry = CIVIC_DRY_RUN !== undefined && CIVIC_DRY_RUN !== '' && CIVIC_DRY_RUN !== '0';
    const result = await deliver({
      folder: process.argv.length === 3 ? (process.argv[2] ?? '') : '',
      token: NOTIFIER_TOKEN ?? '',
      repo: PRIVATE_REPO ?? '',
      dryRun: dry,
      now: Date.now(),
      fetch: globalThis.fetch,
    });
    finish(result);
  } catch {
    crashed();
  }
};

if (isEntry()) await command();
