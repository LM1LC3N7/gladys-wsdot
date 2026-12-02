# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency. It started from the official JavaScript template.

## Commands

```bash
npm install
npm test                                  # node --test --test-timeout=60000
node --test test/app.test.js              # one file
node --test --test-name-pattern "429"     # tests whose name matches
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
node scripts/mutants.mjs                  # mutation check of the guards (scripts/mutants.json)
npx github:GladysAssistant/integration-store .   # store admission checks
```

## Architecture

```
index.js                          SDK wiring only
src/handlers.js                   the SDK handlers (shared with the tests); none waits for Gladys
src/app.js                        WsdotApp: rounds, pace (2 s gap, pauses per source), refusal, queues, status
src/wsdot.js                      one bounded GET per source, refusals, strict reading of each source
src/model.js                      zones (circle, in effect), name resolution, pass and ferry texts
src/config.js                     strict reading of the configuration (manifest `config_schema`)
src/devices.js                    the read-only devices (zone slot, WSDOT ids)
src/i18n.js                       every text, English and French
src/store.js                      /data, never overwritten when unreadable
test/                             node --test, fake Gladys of the SDK, virtual clock (test/kit), fake WSDOT
scripts/cover.mjs                 generates cover.png (800x534), plain Node
scripts/mutants.mjs               mutation check (copies, node_modules copied, process group killed)
```

## Rules

- **The access code never leaves `src/wsdot.js` in clear**: never log a URL, never put the code in a status,
  an error or /data (only two 8-bit salted fingerprints of a refused code;
  the refused code itself is kept whole in memory only, to tell any other code).
- **External ids are forever** (`zone:<slot>`, `route:<TravelTimeID>`, `pass:<MountainPassId>`,
  `terminal:<TerminalID>`), as the keys of `config_schema`, actions and the scene trigger.
- **Never sooner than the interval**, one request at a time, pauses per source; an unknown value is never
  published as 0; stale data is never published as new.
- **Gladys is never waited for** on the reading path nor in a handler.
- **The container rootfs is read-only.** Write only under `/data`.
- **Versions belong to the Release workflow**; 0.1.0 was set by hand once (TODO.md).
- **Changelog**: every user-visible change adds a line under `## [Unreleased]`.
- **User-facing text** is bilingual (English and French), docs kept in sync. Comments explain why, in English.
  Tests never touch the network (a local server at most).
