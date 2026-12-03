# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-03

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr, memory exhaustion from unbounded pong replies; dependency of the integration SDK).

## [0.1.1] - 2026-12-02

### Added

- Highway alerts in effect in up to three zones of Washington State (counts, high priority, summary), with the
  "New WSDOT alert in a zone" scene trigger.
- Travel times (current and average) of up to six WSDOT routes.
- Mountain pass reports (temperature, conditions and restrictions) of up to four passes.
- Drive-up space of the next sailing (read every 15 minutes at least) of up to four Washington State Ferries terminals.
- Grouped reads (one request per kind of data for the whole state), a pace kept across restarts, a pause per
  kind of data on 429 and server errors, and a refused access code that stops the reads until it is changed.

[Unreleased]: https://github.com/LM1LC3N7/gladys-wsdot/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-wsdot/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-wsdot/releases/tag/v0.1.1
