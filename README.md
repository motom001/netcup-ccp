# netcup-ccp

Your own panel for netcup, in one Docker container: DNS zones and records, servers and several customer accounts, through netcup's official APIs. Built on [basis-app](https://github.com/motom001/basis-app), so it looks and behaves like the other apps of the family.

**English** · [Deutsch](README.de.md)

![The panel with demo data: DNS zone with its records](docs/screenshots/dns.png)

> **Status:** first MVP. DNS records can be changed with a preview and followed until they are seen worldwide, DNS works through the new REST API and the legacy API, the sign-in is a stand-in until `@basis-app/server` is on npm. Not affiliated with netcup.

## Try it with made-up data

```sh
docker run --rm -p 8080:8080 -e NETCUP_DEMO=true ghcr.io/motom001/netcup-ccp:next
```

Open http://localhost:8080. Two made-up customer accounts appear; switch between them at the top right.

## Run it with your accounts

Create an API key in the netcup CCP under _Master data → API → API keys_. That one key is enough for netcup's REST API: the panel lists the account's domains itself and changes the DNS records of every domain on netcup's **CloudDNS**.

Domains still on netcup's older name servers can only be changed through the **legacy API** (customer number, legacy API key and API password, under _Legacy API keys_). netcup plans to switch it off; until then, give both and the panel picks the right API per domain. The zone page shows which one it used.

```sh
docker run -d --name netcup-ccp -p 127.0.0.1:8080:8080 --read-only \
  -e ADMIN_PASSWORD_FILE=/run/secrets/admin_password \
  -e NETCUP_API_KEY_FILE=/run/secrets/api_key \
  -v "$PWD/secrets:/run/secrets:ro" \
  ghcr.io/motom001/netcup-ccp:next
```

With the legacy API as well, add `NETCUP_CUSTOMER_NUMBER=10001`, `NETCUP_LEGACY_API_KEY_FILE=…` and `NETCUP_API_PASSWORD_FILE=…`.

![Customer account with API key and optional legacy API (demo)](docs/screenshots/account-form.png)

netcup allows 180 requests per minute per customer account, counted over every program using its keys. The panel keeps well below that (at most 120 of its own), asks netcup for a zone's records at most every 20 s while the DNS status runs, and after netcup has refused because of the limit it waits a minute instead of asking again. "Test connection" says how many requests the panel itself sent in the last minute.

For several accounts and docker compose see [compose.example.yml](compose.example.yml).

### Keeping data on a NAS (Synology and others)

Mount a folder at `/data` (`-v /volume1/docker/netcup-ccp:/data`); the panel then keeps what you set up in it there, no `DATA_DIR` needed. You do not need to care about rights: the container starts as root only for a moment, runs the panel as the **owner of that folder** (or as `PUID`/`PGID` if you set them), takes over what root owns in it, and then drops root for good (as Ablago does). If the panel still cannot write there (read-only mount, network share with root squash, `--user` that does not fit), it does not crash: it starts ephemeral and the overview says why and what helps.

## Settings

Every secret may also come from a file: add `_FILE` to its name and give the path.

| Variable                                              | Meaning                                                                                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                | default `8080`                                                                                                                                                            |
| `ADMIN_PASSWORD`                                      | sign-in for the panel; without it the panel is open (the overview warns)                                                                                                  |
| `READ_TOKEN`                                          | lets another program read with `Authorization: Bearer <token>` (at least 24 characters), such as CustosHome's `netcup_ccp` package; see below                             |
| `PUID`, `PGID`                                        | user and group the panel runs as; without them the owner of the mounted data folder, else 1000:1000                                                                       |
| `DATA_DIR`                                            | where accounts and domains set up in the panel are kept; without it the container is ephemeral                                                                            |
| `NETCUP_DEMO`                                         | `true` adds two made-up accounts                                                                                                                                          |
| `NETCUP_API_KEY`                                      | one customer account: its key of the REST API (64 characters)                                                                                                             |
| `NETCUP_CUSTOMER_NUMBER`                              | its customer number (legacy API only)                                                                                                                                     |
| `NETCUP_LEGACY_API_KEY`, `NETCUP_API_PASSWORD`        | its legacy API keys; a shorter `NETCUP_API_KEY` next to `NETCUP_API_PASSWORD` counts as legacy key                                                                        |
| `NETCUP_DOMAINS`                                      | more domains, comma-separated (the REST API lists the account's domains itself)                                                                                           |
| `NETCUP_NAME`                                         | name in the account switcher                                                                                                                                              |
| `NETCUP_SCP_REFRESH_TOKEN`                            | an SCP offline token instead of connecting in the panel (the panel keeps newer ones it gets)                                                                              |
| `NETCUP_ACCOUNTS`                                     | several accounts: `private,family`, then `NETCUP_PRIVATE_CUSTOMER_NUMBER`, `NETCUP_FAMILY_API_KEY` …                                                                      |
| `DNS_RESOLVERS`                                       | public resolvers the DNS status asks, `Name=address,…` (default Google, Cloudflare, Quad9, OpenDNS)                                                                       |
| `NETCUP_SITES`                                        | websites to watch, comma-separated (`https://` when no scheme is given); more can be added in the panel                                                                   |
| `SITE_CHECK_MINUTES`                                  | minutes between website checks, default `15`; `0` checks only on demand                                                                                                   |
| `NETCUP_WEB_PLESK_URL`, `_USER`, `_PASSWORD`, `_NAME` | a Plesk of the web hosting (and `NETCUP_MAIL_PLESK_…` for mail): address and, optionally, login; more as `NETCUP_WEB_PLESK_2_URL` … `_9_`; can also be added in the panel |

Accounts from the environment are fixed in the panel (only further domains can be added). Accounts set up in the panel are kept in `DATA_DIR/accounts.json` (mode 0600), or only until the next restart without `DATA_DIR`. Keys never go back to the browser.

## Reading from other programs (CustosHome)

With `READ_TOKEN` set (at least 24 random characters, e.g. `openssl rand -hex 32`), another program may read with `Authorization: Bearer <token>`: the customer accounts (`GET /api/netcup-accounts`), domains and zones with their publication status and mail check (`/api/dns/…`), servers (`/api/servers/<account>`), websites (`/api/sites/<account>`) and the container's state. Nothing else: no Plesk logins, no SCP sign-in, no change; any other method or path is refused with 403, a wrong token with 401. CustosHome's `netcup_ccp` package uses it to answer questions about domains, DNS and servers.

## Changing DNS records

"Edit records" turns the table into a form. "Preview" asks the server to compare the list with the records at netcup right now and shows every change (new, changed, deleted); only "Send to netcup" sends them, in one `updateDnsRecords` call. If the zone changed at netcup since the preview, nothing is sent and the panel asks to reload. Records are checked before (A needs IPv4, AAAA IPv6, MX and SRV a priority, no CNAME on `@` …).

![Preview of DNS changes](docs/screenshots/dns-preview.png)

### Where a change has arrived

Below the records, "Publication" shows for every record set how far it has got: **queued** (netcup has it but marks it as not active yet), **saved at netcup**, **on netcup's name servers** (every name server of the zone answers it, asked directly; their SOA serials are shown next to netcup's) and **seen worldwide** (the public resolvers answer it too). After a change, the changed sets come first and the panel checks again every five seconds until they are seen worldwide; it also says when caches must have it at the latest (sent time plus the zone's TTL). Hover a dot to see what a server answered. "Check externally" opens the set on dnschecker.org (resolvers around the world), with the expected value filled in when there is one.

The check asks DNS servers directly, so the container needs outbound DNS (UDP and TCP port 53). Types other than A, AAAA, CNAME, MX, TXT, NS, SRV and CAA show as "not checked". Wildcards are checked with a made-up name under them.

![Publication status of a DNS change (demo)](docs/screenshots/dns-status.png)

## Screens

| Overview                                   | Customer accounts                                   |
| ------------------------------------------ | --------------------------------------------------- |
| ![Overview](docs/screenshots/overview.png) | ![Customer accounts](docs/screenshots/accounts.png) |

| Servers (demo)                           | Phone                                               |
| ---------------------------------------- | --------------------------------------------------- |
| ![Servers](docs/screenshots/servers.png) | ![DNS on the phone](docs/screenshots/phone-dns.png) |

## Servers

The servers come from netcup's Server Control Panel (SCP REST API). It has its own sign-in: on the customer account's page, "Connect to the Server Control Panel" opens netcup's sign-in page with a code, you sign in there with your customer number and confirm, and the panel receives an offline token, never your password. The server list then shows each server's state, uptime, IP addresses, cores, memory and disk. Start, shut down (ACPI), restart (hard) and power off (hard) each ask first and follow netcup's task until it is done.

The token stays valid as long as it is used at least every 30 days; the panel uses it once a day. netcup may hand out a new one on each use: the panel keeps the newest in `DATA_DIR/accounts.json`, or in memory without `DATA_DIR` (then connect again after a restart, or pass one as `NETCUP_SCP_REFRESH_TOKEN`). "Disconnect" ends the sign-in at netcup too. If an IP allow list is set in the SCP's REST API settings, the container's public address must be on it.

## Checks

Under "Checks" (below, next to the container) the panel keeps an eye on what netcup does not show: websites with their certificates, and the mail settings of each domain.

### Websites and certificates

"Websites and certificates" watches the addresses you list per customer account (in the panel, or `NETCUP_SITES`): one GET each, without following redirects, every 15 minutes in the background and when the page opens. It shows the status code and response time, the certificate's end date, days left and issuer, and since when a site has been as it is. A site that does not answer, answers with 5xx or has an expired or untrusted certificate (also a wrong host name) is red; a certificate with fewer than 14 days left, a 4xx answer or plain http is yellow. Red sites and running-out certificates also show on the overview. "Add the domains" fills in `https://<domain>/` for every domain of the account. Results are kept in memory only.

![Websites (demo)](docs/screenshots/sites.png)

### Mail check

"Mail check" asks the first public resolver how other mail servers see the domain: **MX** (where mail goes), **SPF** (one record, ends in `-all` or `~all`, at most 10 DNS lookups), **DKIM** (a key under one of the usual selectors such as `default`, which Plesk uses), **DMARC** (a record under `_dmarc` with a policy, and a report address) and, from the CCP API, **DNSSEC**. Each gets a verdict and the values found.

![Mail check of a domain (demo)](docs/screenshots/mail-check.png)

## Web hosting

netcup's web hosting has no API (the Plesk API is blocked), so "Web hosting" gives links instead: any number of Web and Mail Plesk sign-ins per account, one per hosting package (name, the address of its Plesk sign-in page and optionally its login; added in the panel or as `NETCUP_WEB_PLESK_URL` / `NETCUP_MAIL_PLESK_URL`, `…_2_URL` …), and netcup's CCP and SCP.

The CCP's own direct sign-in (`rsession_init.php` with a session netcup creates) cannot be rebuilt. Instead the panel can keep a Plesk login and sign you in by posting Plesk's login form (`login_up.php`): "Open signed in" asks the container for a one-time page, valid for one minute and served once, which sends user name and password straight on to Plesk. The password is never in the account view, only inside that page. Without a login kept, "Open" just opens Plesk's sign-in page. If one login has several Plesk accounts, an optional Plesk account id (the number after `/switch/id/` in the CCP's auto-login link) switches to it after the sign-in.

![Web hosting (demo)](docs/screenshots/hosting.png)

## What comes next

1. Sign-in through `@basis-app/server` once it is on npm.
2. More of the SCP: snapshots, rescue system, reverse DNS, metrics.

Decisions and open questions: [ADR 0001](docs/adr/0001-architecture.md).

## Develop

```sh
npm install
npm run dev:server   # API with demo data on :8080
npm run dev          # browser part with hot reload on :5173
npm run check        # format, types, tests, build
```

## Licence

[Apache-2.0](LICENSE). netcup is a trademark of netcup GmbH; this project is not affiliated with it.
