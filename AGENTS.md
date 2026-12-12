# Working rules for netcup-ccp

The rules of the family hold here too: [basis-app/AGENTS.md](https://github.com/motom001/basis-app/blob/main/AGENTS.md) (language, commits, branch names, issues, releases, costs, shared base). This file adds only what is special to netcup-ccp.

**English** · [Deutsch](AGENTS.de.md)

## Public repository: nothing real about netcup customers

- No customer numbers, API keys, API passwords, SCP tokens, session ids, HAR files or answers copied from the real CCP, real domains or real IP addresses: not in code, tests, issues, screenshots or logs.
- Examples use the demo accounts (`NETCUP_DEMO=true`): customer numbers `10001`/`10002`, domains under `example.org`, `example.net`, `example.com`, addresses from `192.0.2.0/24`, `198.51.100.0/24` and `2001:db8::/32`.
- Screenshots are made with the demo accounts only.

## Official APIs only

The panel talks to netcup through the documented APIs: the CCP API (JSON) and the SCP REST API. No scraping of the CCP's own pages. Whatever has no API (invoices, contracts, orders) stays out until netcup offers one.

## Shared base

Building blocks, the Workbench and, once it is on npm, sign-in come from `@basis-app/*`. What another app could use goes to basis-app, not here.

## Personas

[docs/personas.md](docs/personas.md).

## Checks

`npm run check` (format, types, tests, build). CI also builds the container and asks it with demo data.
