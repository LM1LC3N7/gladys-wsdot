# Third-party notices

## WSDOT data (Washington State Department of Transportation)

The integration reads, at run time, the WSDOT Traveler Information API (https://wsdot.wa.gov/traffic/api/) and
the Washington State Ferries Terminals API (https://www.wsdot.wa.gov/ferries/api/terminals/documentation/), with
the access code of the user. Attribution shown in the documentation and the configuration screen:

> Data: Washington State Department of Transportation (WSDOT).

No code of WSDOT is used: the client is written from the API documentation (the WCF help pages of each service
and the WSF REST documentation) and from the answers of the API to a missing or unknown access code. The test
answers are built in `test/helpers/setup.js` after the documented shapes; none is a copy of real data. The
integration is not endorsed by WSDOT.

## gladys-testkit

`test/kit/clock.mjs` is copied from gladys-testkit (Apache-2.0, same author as this repository).

## npm dependencies

The only runtime dependency is `@gladysassistant/integration-sdk` (Apache-2.0); its license ships in
`node_modules/@gladysassistant/integration-sdk/LICENSE` of the image.
