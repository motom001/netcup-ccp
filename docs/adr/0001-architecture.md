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

Other programs (CustosHome's `netcup_ccp` package) read with a read token (`READ_TOKEN`, `Authorization: Bearer`), not with the cookie: their runtime sends no cookies. The token may only GET a fixed list of paths (accounts, domains, zones, servers, websites, container); Plesk logins, the SCP sign-in and every change stay with the sign-in in the panel.

### 6. Only netcup's official APIs

| API                                     | Used for                                                    | Sign-in                                                                                     |
| --------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| REST API (`api.netcup.com/v1`, OpenAPI) | domains; DNS of domains on CloudDNS (revisions, changesets) | one API key as bearer token, no session                                                     |
| CCP API (JSON, legacy)                  | DNS of domains not on CloudDNS yet                          | customer number, API key, API password; session 15 min, renewed and re-opened by the client |
| SCP REST API (OpenAPI)                  | servers: list with live state, start/stop through tasks     | OpenID Connect device flow; offline refresh token, valid while used at least every 30 days  |

The REST API lists a customer's domains with `isDnsManaged`; only those on CloudDNS can be changed through it. Per domain the panel takes the REST API when it can and the CCP API otherwise, until netcup switches the CCP API off. On the REST API the records live in revisions: the panel shows the newest revision that is not a draft, and sends a change as one changeset with `autoCommit` and `strict` (a changed record is deleted and created anew with its TTL; a new one gets the TTL most records of the zone have). netcup allows 180 requests per minute per customer account over all programs; the panel counts its own per account, stops itself at 120, and waits a minute after netcup refused. Invoices, contracts and orders have no API and stay out; scraping the CCP is not an option.

### 7. Demo data

`NETCUP_DEMO=true` adds two made-up customer accounts with zones and servers (reserved names and documentation addresses only). Screenshots, tests and CI use them.

### 8. Rights on the data folder like Ablago

The image starts as root only for a moment (`deploy/entry.sh`, the same behaviour as Ablago's image, motom001/dms #1354 and #1466): it picks the user (PUID/PGID, else the owner of the mounted data folder, else 1000:1000, never root), takes over what root owns in the folder (with PUID/PGID everything that is not theirs), and starts the panel with `setpriv --no-new-privs` as that user. A mounted `/data` is used without `DATA_DIR`. `--user` still works and changes nothing. If the panel cannot write there anyway, it starts ephemeral with a red notice instead of crashing in a loop.

This start logic is the same in Ablago and here; once a third app needs it, it belongs into basis-app (for example a shared base image or an entry script in a package).

### 9. DNS status by asking the servers directly

netcup's API tells only whether a record is saved (and its state); it says nothing about the name servers or caches. So the panel finds the zone's name servers (NS through the system resolver), asks each of them directly for its SOA serial and for every record set, and asks a few public resolvers (default Google, Cloudflare, Quad9, OpenDNS; `DNS_RESOLVERS` changes them). A set's stage is the first that is not reached: queued → saved → name servers → worldwide. The last change sent from the panel is kept in memory per account and zone, so the changed sets come first and "seen everywhere at the latest" is the sent time plus the zone's TTL. Plain DNS over port 53 through Node's resolver: no extra package, no DNS-over-HTTPS service that would learn the domains. The demo accounts answer from the demo zone's history with a few seconds' lag per server, so the stages can be watched without the internet.

## Open questions

- ~~SCP tokens in an ephemeral container~~: decided. The panel signs in by device flow (Keycloak realm and public client `scp`, scope `offline_access openid`), keeps the newest refresh token netcup hands out in `DATA_DIR` (in memory without it, over one from `NETCUP_SCP_REFRESH_TOKEN`), and uses every token once a day so none runs out after 30 days.
- **Encrypting stored keys** in `DATA_DIR` with a key from the environment (basis-app's planned encryption, issue #71 there).
- ~~Changing DNS records~~: done with a preview made on the server against the records at netcup, and a fingerprint so that a zone changed in between is not overwritten.
