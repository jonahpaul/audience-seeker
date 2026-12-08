// Shared helpers for the tests of the alert delivery script (docs/decisions/0026, part B). The
// script is `scripts/notify-issues.mjs`; the project does not type-check `.mjs` files, so it is
// loaded with a dynamic import of a computed address and read through the interface declared
// below, copied from the note.
//
// Nothing here reaches the network: every `deliver` call gets a recording `fetch` that answers
// from a script, as the service would. All names, repositories and values are invented.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------------------------
// The script and its interface (0026, part B, "Interface").

export const SCRIPT_PATH = fileURLToPath(
  new URL('../../scripts/notify-issues.mjs', import.meta.url),
);

export const MISSING = 'scripts/notify-issues.mjs does not exist yet (docs/decisions/0026, B)';

export type DeliverResult =
  | 'ok'
  | 'dry_run'
  | 'no_file'
  | 'no_token'
  | 'invalid_file'
  | 'invalid_repo'
  | 'list_failed'
  | 'send_failed';

export interface DeliverInput {
  readonly folder: string;
  readonly token: string;
  readonly repo: string;
  readonly dryRun: boolean;
  readonly now: number;
  readonly fetch: typeof fetch;
}

export interface DeliverOutput {
  readonly result: DeliverResult;
  readonly due: number;
  readonly already: number;
  readonly sent: number;
  readonly deferred: number;
  readonly stale: number;
  readonly status: number | null;
}

export interface NotifyModule {
  readonly deliver: (input: DeliverInput) => Promise<DeliverOutput>;
}

export const OUTPUT_KEYS: ReadonlyArray<string> = [
  'already',
  'deferred',
  'due',
  'result',
  'sent',
  'stale',
  'status',
];

/** The script's module; a clear failure while the script does not exist. */
export const loadScript = async (): Promise<NotifyModule> => {
  if (!existsSync(SCRIPT_PATH)) throw new Error(MISSING);
  const address = pathToFileURL(SCRIPT_PATH).href;
  const loaded: unknown = await import(address);
  const isModule = typeof loaded === 'object' && loaded !== null;
  if (!isModule || typeof Reflect.get(loaded, 'deliver') !== 'function') {
    throw new Error('scripts/notify-issues.mjs does not export a function named deliver');
  }
  return loaded as NotifyModule;
};

type Counts = Partial<Omit<DeliverOutput, 'result'>>;

/** A result with every count zero and no status, then `over`. */
export const outcome = (result: DeliverResult, over: Counts = {}): DeliverOutput => {
  const zero = { due: 0, already: 0, sent: 0, deferred: 0, stale: 0, status: null };
  return { result, ...zero, ...over };
};

// ---------------------------------------------------------------------------------------------
// Alerts and the alerts file (0026, part A, rule 1, and part B, rule 2; 0025, rule 8).

export type AlertKind = 'actionable' | 'cancelled' | 'postponed' | 'moved';

export const KINDS: ReadonlyArray<AlertKind> = ['actionable', 'cancelled', 'postponed', 'moved'];

/** 0025, rule 8: the title's word for each kind. */
export const TITLE_WORD: Readonly<Record<AlertKind, string>> = {
  actionable: 'Open to attend',
  cancelled: 'Cancelled',
  postponed: 'Postponed',
  moved: 'Changed',
};

/** One alert as it is stored, with the file's keys. */
export interface StoredAlert {
  readonly body: string;
  readonly day: string;
  readonly event_id: string;
  readonly key: string;
  readonly kind: string;
  readonly title: string;
}

/**
 * A key in its form (0026, part B, rule 2): `alert-` and 24 lower-case hex characters, one for
 * each seed. The script cannot recompute a key (0025, rule 7, hashes the day's changes too), so
 * any key of this form is valid; these are invented.
 */
export const keyFor = (seed: string): string => {
  const digest = createHash('sha256').update(`invented-alert:${seed}`).digest('hex');
  return `alert-${digest.slice(0, 24)}`;
};

/** An event id in its stored form (0017): `evt-` and 24 lower-case hex characters. */
export const eventIdFor = (seed: string): string => {
  const digest = createHash('sha256').update(`invented-event:${seed}`).digest('hex');
  return `evt-${digest.slice(0, 24)}`;
};

export interface AlertOptions {
  readonly kind?: AlertKind;
  readonly eventId?: string;
  readonly day?: string;
  readonly date?: string; // the event's date in the title, in one of its three forms
  readonly title?: string;
  readonly lead?: string; // the body's text before the key line
  readonly body?: string; // the whole body; replaces `lead` and the key line
  readonly key?: string;
}

/** A valid alert: a key of its own for each seed, its title in its kind's form. */
export const makeAlert = (seed: string | number, options: AlertOptions = {}): StoredAlert => {
  const kind = options.kind ?? 'actionable';
  const eventId = options.eventId ?? eventIdFor(String(seed));
  const day = options.day ?? '2031-07-10';
  const key = options.key ?? keyFor(String(seed));
  const lead = options.lead ?? `An invented gathering, number ${String(seed)}, changed.`;
  const date = options.date ?? '2031-07-20';
  return {
    body: options.body ?? `${lead}\n\n- **Invented Hall Meeting**\n\n\`${key}\`\n`,
    day,
    event_id: eventId,
    key,
    kind,
    title: options.title ?? `${TITLE_WORD[kind]}: ${date}`,
  };
};

export type Alerts = ReadonlyArray<StoredAlert>;

/** `count` valid alerts, numbered from `from`. */
export const makeAlerts = (count: number, options: AlertOptions = {}, from = 1): Alerts => {
  return Array.from({ length: count }, (_, index) => makeAlert(from + index, options));
};

/** The value with every object's keys in ascending order, as canonical JSON writes them. */
const sortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries.map(([name, inner]) => [name, sortedKeys(inner)]));
};

/** Any value as canonical JSON text, ending with a line feed. */
export const canonical = (value: unknown): string => {
  return `${JSON.stringify(sortedKeys(value), null, 2)}\n`;
};

/** The text of a valid alerts file holding `alerts`. */
export const alertsFile = (alerts: ReadonlyArray<unknown>): string => {
  return canonical({ alerts, version: 1 });
};

// ---------------------------------------------------------------------------------------------
// Temporary private checkouts.

const folders: Array<string> = [];

/** A new empty folder standing for the private checkout. */
export const emptyFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), 'notify-issues-'));
  folders.push(folder);
  return folder;
};

/** A folder whose `state/alerts.json` holds `text` exactly. */
export const folderWith = (text: string): string => {
  const folder = emptyFolder();
  mkdirSync(join(folder, 'state'));
  writeFileSync(join(folder, 'state', 'alerts.json'), text);
  return folder;
};

/** A folder whose alerts file holds `alerts`. */
export const folderWithAlerts = (alerts: ReadonlyArray<unknown>): string => {
  return folderWith(alertsFile(alerts));
};

/** Removes every folder made by this module. For `afterEach`. */
export const removeFolders = (): void => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
};

// ---------------------------------------------------------------------------------------------
// A recording fetch.

/** One request as the script made it, whatever form it gave it in. */
export interface SentRequest {
  readonly url: URL;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | null;
  readonly redirect: string | undefined;
  readonly signal: unknown;
}

export interface Recorder {
  readonly fetch: typeof fetch;
  readonly requests: Array<SentRequest>;
}

const textOf = (body: unknown): string | null => {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
  if (body instanceof URLSearchParams) return body.toString();
  return `[unreadable body: ${Object.prototype.toString.call(body)}]`;
};

const recordOf = async (input: RequestInfo | URL, init?: RequestInit): Promise<SentRequest> => {
  if (input instanceof Request) {
    const own = await input.clone().text();
    return {
      url: new URL(input.url),
      method: (init?.method ?? input.method).toUpperCase(),
      headers: new Headers(init?.headers ?? input.headers),
      body: init?.body === undefined ? (own === '' ? null : own) : textOf(init.body),
      redirect: init?.redirect ?? input.redirect,
      signal: init?.signal ?? input.signal,
    };
  }
  return {
    url: new URL(input instanceof URL ? input.href : input),
    method: (init?.method ?? 'GET').toUpperCase(),
    headers: new Headers(init?.headers),
    body: textOf(init?.body),
    redirect: init?.redirect,
    signal: init?.signal,
  };
};

/** How the fake answers a request; a throw becomes a rejection of `fetch`. */
export type Answer = (request: SentRequest, index: number) => Response | Promise<Response>;

/** A fetch that records each request and answers with `answer`. */
export const recordingFetch = (answer: Answer): Recorder => {
  const requests: Array<SentRequest> = [];
  const fake = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = await recordOf(input, init);
    requests.push(request);
    return answer(request, requests.length - 1);
  };
  return { fetch: fake as typeof fetch, requests };
};

/** A fetch that must not be called: it records the call and rejects. */
export const forbiddenFetch = (): Recorder => {
  return recordingFetch(() => {
    throw new Error('no request may be made in this case');
  });
};

/** A JSON answer, with `extra` headers. */
export const json = (
  body: unknown,
  status = 200,
  extra: Readonly<Record<string, string>> = {},
): Response => {
  const headers = { 'content-type': 'application/json; charset=utf-8', ...extra };
  return new Response(JSON.stringify(body), { status, headers });
};

// ---------------------------------------------------------------------------------------------
// The issue service, as far as the script uses it.

export const API = 'https://api.github.com';
export const REPO = 'owner-x/repo-y';
export const ISSUES_PATH = `/repos/${REPO}/issues`;

export interface ListedIssue {
  readonly number: number;
  readonly state: 'open' | 'closed';
  readonly title: string;
  readonly body?: string | null;
}

type IssueState = 'open' | 'closed';

/** A listed issue; `body` undefined leaves the key out. */
export const issue = (
  n: number,
  body: string | null | undefined,
  state: IssueState = 'open',
): ListedIssue => {
  const base: ListedIssue = { number: n, state, title: `Invented issue ${String(n)}` };
  return body === undefined ? base : { ...base, body };
};

/** `count` listed issues whose bodies hold no key. */
export const plainIssues = (count: number, from = 1): ReadonlyArray<ListedIssue> => {
  return Array.from({ length: count }, (_, index) => {
    return issue(from + index, `Nothing to see in invented issue ${String(from + index)}.`);
  });
};

export interface ServiceScript {
  /** The pages of the listing, from page 1; a page past the end is empty. */
  readonly pages?: ReadonlyArray<ReadonlyArray<unknown>>;
  /** An answer for listing page `page` (from 1); undefined for the page itself. */
  readonly list?: (page: number) => Response | Error | undefined;
  /** The `Link` header of listing page `page`'s own answer; undefined for none. */
  readonly link?: (page: number) => string | undefined;
  /** An answer for the `index`-th creation (from 0); undefined for a 201. */
  readonly create?: (index: number) => Response | Error | undefined;
}

export interface Service extends Recorder {
  readonly listings: () => ReadonlyArray<SentRequest>;
  readonly creations: () => ReadonlyArray<SentRequest>;
}

const isListing = (request: SentRequest): boolean => {
  return request.method === 'GET' && request.url.pathname === ISSUES_PATH;
};

const isCreation = (request: SentRequest): boolean => {
  return request.method === 'POST' && request.url.pathname === ISSUES_PATH;
};

/** A fake of the issue service for REPO: listing by `page`, creation with a 201. */
export const service = (script: ServiceScript = {}): Service => {
  let created = 0;
  const recorder = recordingFetch((request) => {
    if (request.url.origin !== API) throw new Error('a request to another host');
    if (isListing(request)) {
      const page = Number(request.url.searchParams.get('page') ?? '1');
      const special = script.list?.(page);
      if (special instanceof Error) throw special;
      if (special !== undefined) return special;
      const link = script.link?.(page);
      return json(script.pages?.[page - 1] ?? [], 200, link === undefined ? {} : { link });
    }
    if (isCreation(request)) {
      const index = created;
      created += 1;
      const special = script.create?.(index);
      if (special instanceof Error) throw special;
      if (special !== undefined) return special;
      return json({ number: 9000 + index, state: 'open' }, 201);
    }
    return json({ message: 'Not Found' }, 404);
  });
  return {
    ...recorder,
    listings: () => recorder.requests.filter(isListing),
    creations: () => recorder.requests.filter(isCreation),
  };
};

/** A `Link` header in the service's form, naming listing page `page` with `rel`. */
export const linkTo = (page: number, rel: string, origin: string = API): string => {
  const query = `state=all&per_page=100&page=${String(page)}`;
  return `<${origin}${ISSUES_PATH}?${query}>; rel="${rel}"`;
};

/** The title and body of a creation request, parsed. */
export const createdIssue = (request: SentRequest | undefined): unknown => {
  return JSON.parse(request?.body ?? 'null') as unknown;
};
