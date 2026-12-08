# 0021: Events in a run

Last work item of spec §11, step 8. It joins 0017 (event records), 0018 (reading a signal), 0019 (matching), 0020 (score and status) and 0022 (the dashboard's event sections) inside the collection run. Contracts C02 to C07, C08 and C09 for stored state, C13, C16 and C24. It is built alone, after the items it joins are on `main`.

## Why

The five items before it are pure functions that nothing calls. This item calls them from the run: an entry that mentions the subject and announces an occasion becomes a sighting, sightings become or update events, events are scored, stored, and shown.

## What is added

- **`config/events.json`**, private and optional. Without it the run behaves exactly as today and touches no event file.
- **`state/events.json`**, the events file of 0017.
- **`state/signals.json`**, a small file with what scoring needs from each entry's text, because the text itself is never stored (C18).

## Interface

```ts
// src/domain/events-config.ts (new)
export interface EventsConfig {
  readonly windowDays: number; // 1 to 730
  readonly officeEnds: string | null; // 'YYYY-MM-DD'
  readonly places: ReadonlyArray<Place>; // 0018's Place
  readonly ticketHosts: ReadonlyArray<string>;
  readonly videoHosts: ReadonlyArray<string>;
  readonly listingSources: ReadonlyArray<SourceId>;
}
export const decodeEventsConfig: (input: unknown) => Result<EventsConfig, ConfigError>;

// src/domain/signals.ts (new)
export interface StoredSignal {
  readonly id: string; // evidence id
  readonly contentHash: string; // the record's content hash when the signal was read
  readonly wording: Wording;
  readonly attributed: boolean;
  readonly livestream: boolean;
  readonly notice: 'cancelled' | 'postponed' | null;
}
export const encodeSignalsFile: (signals: ReadonlyArray<StoredSignal>) => string;
export const decodeSignalsFile: (input: unknown) => Result<ReadonlyArray<StoredSignal>, StateError>;

// src/pipeline/events-step.ts (new): pure, called by the run
export interface ReadSignal {
  readonly evidenceId: string;
  readonly signal: EventSignal; // 0018
}
export const eventsStep: (input: {
  readonly config: EventsConfig;
  readonly today: string;
  readonly events: ReadonlyArray<EventRecord>; // stored
  readonly signals: ReadonlyArray<StoredSignal>; // stored
  readonly evidence: ReadonlyArray<Evidence>; // after this run's merge
  readonly read: ReadonlyArray<ReadSignal>; // one per matched entry of this run that carries a signal
  readonly unread: ReadonlyArray<string>; // evidence ids of matched entries of this run that carry none
}) => { readonly events: ReadonlyArray<EventRecord>; readonly signals: ReadonlyArray<StoredSignal> };
```

`RunSummary` gains two optional counts, `events` and `eventsChanged`.

## Rules

1. **Off without configuration.** When `config/events.json` is absent, the run reads and writes no event file, passes no events to the renderers, and its outputs, summary and log lines are byte for byte what they are today. Every existing run test stays as it is.
2. **Configuration.** `config/events.json` is one object with exactly these keys: `window_days` (whole number, 1 to 730), `office_ends` (a real date or null), `places` (0 to 200 objects with `city`, `aliases`, `venues`, `time_zone`; cleaned text of 1 to 100 characters, a zone the runtime knows, at most 50 aliases and 50 venues each, no city twice), `ticket_hosts` and `video_hosts` (0 to 100 host names each, lower case, no scheme, path or port), `listing_sources` (source ids, each present in `config/sources.json`, none twice). Anything else, an unknown key included, is a `config` failure before any request, as for the other configuration files. An example with invented values is `config/events.example.json`.
3. **Stored state is read before any request.** A `state/events.json` or `state/signals.json` that does not decode is a `storage` failure before anything is fetched or written (C09). An absent file is an empty list.
4. **Reading a signal.** For each entry that becomes an evidence record in this run, the run calls `readEventSignal` (0018) with: the run's start instant; the configured time zone; `window_days`; the places and the two host lists; `firstParty` true when the source's authority is `official_office`, `subject_first_party` or `organizer_first_party`; the source's own address; and `entriesAreEvents` true when the source is in `listing_sources`. An entry that is not kept as evidence is never read. An entry too old for its source's age limit is never read (0016). When one evidence id comes twice in a run, the signal of the last one counts, as for the record itself.
5. **Sightings.** Each read signal, with the stored evidence record of its id after this run's merge, is a sighting (0019). It is marked `changed` when its id is new or its content changed in this run.
6. **Events.** The stored events and the sightings go through `applySightings` with the run's day.
7. **Stored signals.** A read signal is stored for its entry when the entry is new, changed, in no stored event, or has no stored signal; otherwise the stored one stays, so a repeat of a run changes nothing. `livestream` is true when the signal's facts hold a livestream address. An entry that changed in this run and now carries no signal loses its stored signal: it stays in its event's evidence and no longer counts toward the score. A stored signal whose id is not in the evidence file is dropped.
8. **Scores.** Every event, touched or not, then goes through `rescore` (0020) with the run's day and `office_ends`. Its scored entries are the evidence records in the event's evidence list that are in the evidence file and have a stored signal: source, authority, publication instant, first-seen day and content hash from the record; the host from the record's address, lower case, or unknown; the rest from the stored signal. An evidence record without a stored signal is left out.
9. **Outputs.** The events are passed to the digest and the dashboard (0022). The digest's existence follows 0022's rule 12.
10. **Order of writes.** The evidence file, the health file, the events file, the signals file, then the markers file, then the digest, then `README.md`; each only when its text changed. Markers stay last among the state files, for the reason given in the run today: a stored marker makes the next request conditional, so nothing that the next run needs to rebuild may be written after it.
11. **A failed write heals.** When a run fails after the evidence file is written and before the events file, the next run sees the same entries as unchanged and in no stored event, so they are live sightings again (0019) and the events are made then.
12. **Repeating a run changes nothing (C05, C24).** The same answers from every source under the same clock give byte-identical files, and a second run on the result writes nothing.
13. **Failure of one source.** A source that failed or answered "not modified" gives no sightings. Its events, signals and scores stay as stored (C08, C11), apart from rule 8's rescoring by date.
14. **Logs (C16).** `run_finished` gains two optional whole-number fields, `events` (events stored after the run) and `events_changed` (events that are new or differ from what was stored), present only when the feature is on. Nothing else about an event is ever logged: no id, title, date or place.
15. **Both workflows.** A run over only the rendered-page adapter follows the same rules.
16. **Pure where it can be.** `eventsStep` reads no clock, environment or store. The run supplies everything.

## Acceptance criteria

1. With no `config/events.json`: every existing run fixture gives today's files, summary and log lines; `state/events.json` and `state/signals.json` are neither read nor written, even when present and malformed.
2. `decodeEventsConfig`: the example file; every key missing, of the wrong type and out of range; an unknown key; a repeated city, host or source id; a zone the runtime does not know; a listing source that is not a configured source fails the run as `config`.
3. `decodeSignalsFile` and `encodeSignalsFile`: round trip, canonical bytes, sorted by id, and a refusal for each broken rule (wrong type, unknown key, a repeated id, an id without the evidence-id shape).
4. A first run over fixtures: an announcement on a first-party feed and a report of it on a second source give one event with both records, the organizer's date and place, a score and a status from 0020, and the event on the dashboard and in the digest.
5. A second run with the same answers writes nothing.
6. A later run in which the announcement changes its time: the event keeps its id, the change is in its history, on the dashboard's Changed section and in that day's digest.
7. A first-party notice of cancellation in a later run: status `cancelled`.
8. The day after the event: status `past` with no source read at all.
9. An entry that mentions the subject and carries no signal is evidence and no event. An entry with a signal that does not mention the subject is neither.
10. A listing source: an entry with a date and no occasion word is an event; the same entry on another source is not.
11. A changed entry that no longer carries a signal: its stored signal is gone, the record stays in the event, and the score follows.
12. Malformed `state/events.json`, and malformed `state/signals.json`: `storage`, no request made, nothing written.
13. A write of the events file that fails: `storage`; the markers file is not written; the next run makes the events.
14. A failed source and a "not modified" source leave their events untouched.
15. The log: the two counts and nothing else about events; a scan of every log line of the fixture runs finds no title, place, date or event id.
16. Seeded properties of `eventsStep`: any order of its input lists gives the same bytes; applying it to its own result with nothing read changes nothing; every stored signal's id is in the evidence; every event survives the events file's encoder and decoder.
17. Determinism: the fixture runs under a changed system clock and `TZ` give the same bytes.

## Settled while the tests were written

- **The signals file** is `{ "signals": [ … ], "version": 1 }`, written like the other state files: keys sorted, two-space indent, a final line feed, entries sorted by id. Each entry has exactly `attributed`, `content_hash`, `id`, `livestream`, `notice` and `wording`. A repeated id is refused at the later entry.
- **A listing source that is not configured** is found by the run, which has both files, not by the decoder: the run fails as `config` before any request.
- **Configuration errors** name the file's own keys (`places[0].time_zone`).
- **The lists `eventsStep` returns** are sorted by id.
- **Empty files.** With the feature on, the events file and the signals file are written by the first run even when they are empty, as the other state files are.
- **A later run with the same answers** in a later slot writes only the markers file.
- **A new event's first score is in its history.** An event is created as a lead and scored in the same run, so an event that starts as `confirmed` has one history entry, lead only to confirmed, on its first day, and that line is in the dashboard's Changed section and the day's digest beside the new event.
- **Rule 7, spelled out.** An entry that is in a stored event, unchanged, and has a stored signal keeps the stored one even when it is read again. A changed entry that carries no signal now loses its stored signal. An unchanged entry that is not read keeps it.

## Added after the review

The review found that a change to an entry could be lost for good. Rule 11's healing worked only for new entries: when a run stored an entry's new content in the evidence file and then failed before the events file, the next run saw the entry as unchanged, and the event kept its old time, or missed a cancellation, with nothing to show it. The same happened to entries that changed while the feature was switched off. These rules replace what rules 5, 7 and 11 say about "changed", and win over them.

- **A stored signal remembers the content it was read from.** `StoredSignal` gains `contentHash`, the evidence record's content hash at the time the signal was read; in the file the key is `content_hash`, 64 lower-case hex characters.
- **Changed means the hashes differ.** A sighting is marked `changed` when its entry has no stored signal, or the stored signal's content hash differs from the record's. What this run's merge added or changed is no longer asked: `eventsStep` loses its `added` and `changed` inputs. A failed run therefore cannot hide a change: the events file is written before the signals file, and both before the markers. If the events write fails, the stored signal still carries the old hash and the entry is changed in the next run. If the signals write fails after the events file was written, the entry is changed again in the next run and its facts are applied a second time, which changes nothing. The first draft of this note had the two files the other way round, which would have kept the bug for a failed events write.
- **Which signal is stored.** A read signal replaces the stored one, with the record's present hash, when the sighting is changed; otherwise the stored one stays. An entry read in this run that carries no signal loses its stored signal when the hashes differ, and keeps it when they are equal. An entry not read in this run keeps what it has.
- **A lost signals file** makes every entry that is read again changed once: its facts are applied to its event again, and after that run everything is stable.
- **A reader that throws costs one entry, not the source.** If reading the signal of one entry throws, that entry is left out of both lists, its stored signal stays, the source's records are stored as before, and the run counts it: `run_finished` gains a third optional whole-number field, `signals_failed`, present only when it is above zero, and `RunSummary` gains `signalsFailed` likewise.
- **One read with the feature off.** The run reads `config/events.json` once to learn whether the feature is on. That is the only difference from a run before this item when the file is absent; a store that cannot answer that read fails the run as `storage`, as for the other files.

Added after the reviewer confirmed these fixes:

- **A stale signal freezes its event's score and status.** After a failed signals write, or a reader that threw, an event can hold a status that came from an entry's new content while the stored signal is still the old one. A run that does not read that entry would then score the event from the old signal and write a change that never happened, and the next run would write it back. So: while any evidence record of an event has a stored signal whose content hash differs from the record's, after this run's reads, the event's score and status stay as stored. The one exception is `past`: when the event's date has passed, it becomes `past` as rule 8 says. The freeze ends when the entry is read again.
- **An entry twice in one answer, the last reading throwing:** the entry is left out of both lists, whatever its earlier occurrence gave.

A frozen event whose stale entry has left its feed stays frozen until its date passes. That needs a failed write and a vanished entry together, and the stored status is the right one, so it is accepted.

## Limits, for the owner

- **Entries stored before this item** become events only when their source lists them again in a later answer. An entry that has left its feed stays evidence without an event, because its text was not kept.
- **A source that answers "not modified"** is not read, so turning this on does not make events from it until its feed next changes.
- **Possible duplicates** are listed and never cleared here. Clearing one needs a way for the owner to record the decision; that is a later item.

## Out of scope

- Alerts on a new or changed event (step 9).
- An owner's decision on a possible duplicate, and splitting a wrong merge.
- Reading the organizer or the event class from text.
- Making events from stored excerpts.
