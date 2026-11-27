# gladys-wsdot

Unofficial [Gladys Assistant](https://gladysassistant.com) integration for the roads of Washington State (United
States): highway alerts around up to three zones, travel times, mountain pass reports (Snoqualmie, Stevens...) and
Washington State Ferries drive-up space, read from the official
[WSDOT Traveler Information API](https://wsdot.wa.gov/traffic/api/) with a free access code. One request per kind
of data for the whole state, at an interval of 5 to 60 minutes (passes: 30 minutes at the most often).

Data: Washington State Department of Transportation (WSDOT). This integration is not an official source and is
not endorsed by WSDOT.

This integration has **never been tested with a real access code** (none was available while it was written): it
follows the official documentation, and its tests run against a fake WSDOT server shaped on it.

User documentation: [English](docs/en.md), [français](docs/fr.md). Contributors: [CLAUDE.md](CLAUDE.md).

License: Apache-2.0 ([LICENSE](LICENSE), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
