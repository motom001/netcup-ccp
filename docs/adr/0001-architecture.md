# ADR 0001: The panel as one container on basis-app

**English** · [Deutsch](0001-architecture.de.md)

- **Status:** proposed
- **Date:** 2026-12-12

## Context

netcup's customer control panel (CCP) is slow to use for everyday tasks such as changing a DNS record, and it knows only one customer account per sign-in. Jo and Kim (personas) want their own panel at home: one container, keys passed in at start, several customer accounts, the look and behaviour of the other apps of the family. Thomas decided on 2026-12-12: MVP first, start with the container and the screens, sign-in can come later.

## Decisions

### 1. Built on basis-app from npm

The browser part uses `@basis-app/ui` (tokens, building blocks, three columns) and `@basis-app/workbench` (frame, areas, overview, search, phone steps) as published on npm. `@basis-app/server` (accounts, second factor, OAuth) is not on npm yet; until it is, a small stand-in sign-in is used (decision 4). Nothing is copied from basis-app.

### 2. One Node process, no framework

The server is plain `node:http` with a Web `Request` → `Response` handler, like basis-app's ADR 0001. It serves the built browser part (Vite, React) and a JSON API under `/api`. One image, one process, no database.

### 3. Configuration by environment, ephemeral by default

Everything needed comes from environment variables; every secret may come from a file (`<NAME>_FILE`, Docker and Podman secrets), so it does not show in `docker inspect`. Without `DATA_DIR` the container writes nothing and works with a read-only root file system. With `DATA_DIR` on a volume it keeps what is set up in the panel (`accounts.json`, mode 0600).

| Where a customer account comes from | Can be changed in the panel                 |
| ----------------------------------- | ------------------------------------------- |
| environment (`NETCUP_…`)            | only further domains                        |
| set up in the panel                 | everything; kept in `DATA_DIR` or in memory |
| demo (`NETCUP_DEMO=true`)           | nothing (made-up data)                      |

Keys never go back to the browser; it sees at most the last four characters of the API key.

### 4. Several customer accounts, one switcher

Every account has its own customer number and keys. A switcher in the bar above the Workbench chooses the account (like the house switcher of DomusVox), kept per browser. DNS and servers always show the chosen account; its name stands above the list.

### 5. Stand-in sign-in until @basis-app/server is out

`ADMIN_PASSWORD` turns on a sign-in for one admin: session in memory, cookie HttpOnly and SameSite=Strict, slowed down after failed tries, changes only from the panel's own origin. Without it the panel is open and the overview warns. Replaced by `@basis-app/server` (accounts, second factor) once it is on npm.

### 6. Only netcup's official APIs

| API                    | Used for              | Sign-in                                                                                     |
| ---------------------- | --------------------- | ------------------------------------------------------------------------------------------- |
| CCP API (JSON)         | DNS zones and records | customer number, API key, API password; session 15 min, renewed and re-opened by the client |
| SCP REST API (OpenAPI) | servers (next step)   | OpenID Connect device flow; offline refresh token, valid while used at least every 30 days  |

Domain functions of the CCP API are for resellers only, and it has no call that lists a customer's domains, so the domains of an account are listed in the configuration or in the panel. Invoices, contracts and orders have no API and stay out; scraping the CCP is not an option.

### 7. Demo data

`NETCUP_DEMO=true` adds two made-up customer accounts with zones and servers (reserved names and documentation addresses only). Screenshots, tests and CI use them.

## Open questions

- **SCP tokens in an ephemeral container:** if the refresh token rotates on use, a token passed by environment goes stale after the first refresh unless the new one is kept. Options: keep it in `DATA_DIR`, or run the device flow at every start. To be decided with the SCP step.
- **Encrypting stored keys** in `DATA_DIR` with a key from the environment (basis-app's planned encryption, issue #71 there).
- ~~Changing DNS records~~: done with a preview made on the server against the records at netcup, and a fingerprint so that a zone changed in between is not overwritten.
