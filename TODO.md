# TODO

## Before announcing

- [ ] Test with a real access code (none was available): the four answers, their size (the whole state at once),
      the `Date` header, the names of routes, passes and terminals, and the refusal of a wrong code (seen from the
      VM: 401 without code, 400 "Bad Request" on the traffic services and 400 with a JSON `Message` on the ferries
      services for an unknown code).
- [ ] Install it on a real Gladys 5.3+ with a zone, a route, a pass and a terminal: Discovery, values, status,
      scene trigger in the scene editor.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store (after the first release).
- [ ] Store keywords kept out of the manifest (no `keywords` field): WSDOT, Washington State, Seattle, traffic,
      travel times, mountain passes, Snoqualmie, Stevens Pass, ferries, WSF.

## To confirm on the live API

- [ ] The values of `Priority` (Highest, High, Medium, Low, Lowest assumed) and of `RoadName` (shown as sent).
- [ ] Whether `CurrentTime` 0 is the only "no data" value of a travel time (read as unknown).
- [ ] How old a pass report can be in summer: older than 24 h it is not published.
- [ ] Whether `terminalsailingspace` lists past departures (only those from the time of the answer are used).
- [ ] The values of `EventStatus` (closed values assumed: closed, cleared, inactive, ended).
- [ ] Whether a `Retry-After` comes with a 429 (honoured when present, 10 min doubled otherwise).

## Decisions

- **Version 0.1.0** set by hand in package.json, package-lock.json, the manifest and its `docker_image`
  (`ghcr.io/lm1lc3n7/gladys-wsdot:0.1.0`).
- **SDK `^0.16.1`**, the latest published (2026-11-27, npm registry `dist-tags.latest`).
- **Manifest**: `countries: ["US"]` with `gladys_version: ">=5.3.0"` (Louis, 2026-11-12); category `transport`.
- **Grouped reads**: one request per kind of data for the whole state (no bbox in the API); zones, routes, passes
  and terminals are filtered here. Only the kinds the configuration uses are read.
- **Pace**: interval 5-60 min (10 by default), passes 30 min at the fastest, 2 s between two requests, one at a
  time. A configuration change never reads sooner: zones are evaluated against the alerts already read.
- **Pauses per kind of data** (an endpoint in trouble never holds the others): 429 10 min, 5xx and other statuses
  2 min, doubled, 1 min-6 h, `Retry-After` honoured, kept in /data.
- **Refusal** (review r1 B1): only when every kind the configuration needs refuses the code, none having
  accepted it since (last answer per kind, in memory; reset by a new code or the button) (401, or the 400 bodies seen for an unknown
  code); a single service refusing while another accepts is paused like an error. Kept in /data with two 8-bit
  fingerprints (one salted hash under two labels, never more, never the code); lifted by another code or by the test
  button (one round, 5 min at least after the last attempt). No automatic retry.
- **Redirects are never followed** (`redirect: 'manual'`, read as an unexpected answer): the code stays at WSDOT.
- **Unknown values**: travel time 0 or absent, temperature null, drive-up space hidden or several destinations:
  not published. Travel times older than 2 h, pass reports older than 24 h: not published; dated values are sent
  once per source time (memory, cleared at each connection and for a created device).
- **Device ids**: zones by slot (`zone:1..3`); routes, passes and terminals by their WSDOT id (resolved from a
  name through the names WSDOT sent, kept in /data).
- **Gladys never waited for**: states, scene events, Discovery and status go through latest-wins queues; the
  handlers answer at once (lesson of the waves 1-2 of lot 25).
- **/data**: unreadable or slower than 2 s: never overwritten, read again every 10 s and merged; until then the
  first read waits 5 min after the start.
- **Service refusals** (review r2): a service refusing the code alone is paused with its own kind (`denied`,
  shown as such); those pauses are lifted when the code is refused, by the button and by a new code, so no
  hidden retry follows a refusal. A service refusal counts for two of its intervals, and any other answer of
  that service (network, 5xx...) forgets it. A new code forgets the refusals and pauses of the old one; after a
  restart (the old code unknown) a service pause runs out (6 h at most).
- **A new code is always tried** (review r3): the refused code is kept whole in memory only (never in /data nor a
  log), so any other code lifts the refusal in the process, whatever its fingerprints. After a restart the two
  8-bit fingerprints tell it (missed once in 65536: the button lifts that case); a code matching them is then held
  whole. A refusal of a /data unreadable at the start and read later holds only the code it was written for.
- **Stop** (review r1 B2): a `stopped` flag set by `stop()`, cleared by the next configuration; a /data reload
  in progress at the stop is dropped (no merge, no timer, no read).
- **Alerts in effect** (review r1): listed, `EventStatus` not closed (closed/cleared/inactive/ended, case ignored),
  started; `EndTime` is an estimate and never excludes. `Priority` compared without case.
- **Ferries** (review r1): read every 15 min at least, never replayed (connection, created device); a BOM before a
  200 JSON body is removed; scene texts bounded in UTF-16 units.
- **Configuration saved during a request** (review r1): the answer is kept when the code is the same, and the
  sources not read in that round are read at once.
- **Manifest name** "WSDOT (unofficial)" (review r1).
- **No widget, no scene action** in 0.1.0; no `location: true` (the zones are typed).
- **Equivalent mutant** (guard kept, no test can kill it): `at !== null` before announcing alerts; without a
  server time no alert time passes the `<= at + 5 min` check either (dates before 2000 are refused).
- **Not testable without a code**: fake WSDOT server after the official documentation (said in the docs).

## Next patch

- Review r4 minor (`_lots/lot25/reviews/wsdot-r4.md`): cap the per-service `denied` pause at 1 h (or keep the code fingerprint in the pause), so a code changed while the module is stopped never waits up to 6 h on one service.
