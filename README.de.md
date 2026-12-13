# netcup-ccp

Dein eigenes Panel für netcup in einem Docker-Container: DNS-Zonen und -Einträge, Server und mehrere Kundenkonten, über die offiziellen APIs von netcup. Aufgebaut auf [basis-app](https://github.com/motom001/basis-app), daher sieht es aus und verhält sich wie die anderen Apps der Familie.

[English](README.md) · **Deutsch**

![Das Panel mit Demo-Daten: DNS-Zone mit ihren Einträgen](docs/screenshots/dns.png)

> **Stand:** erstes MVP. DNS-Einträge lassen sich mit Vorschau ändern und bis zur weltweiten Sichtbarkeit verfolgen, DNS läuft über die neue REST-API und die Legacy-API, die Anmeldung ist eine Übergangslösung, bis `@basis-app/server` auf npm ist. Kein Angebot von netcup.

## Mit erfundenen Daten ausprobieren

```sh
docker run --rm -p 8080:8080 -e NETCUP_DEMO=true ghcr.io/motom001/netcup-ccp:next
```

http://localhost:8080 öffnen. Zwei erfundene Kundenkonten erscheinen; oben rechts wechselst du zwischen ihnen.

## Mit deinen Konten betreiben

Leg im netcup CCP unter _Stammdaten → API → API-Keys_ einen API-Key an. Dieser eine Key reicht für netcups REST-API: Das Panel listet die Domains des Kontos selbst auf und ändert die DNS-Einträge jeder Domain auf netcups **CloudDNS**.

Domains, die noch auf netcups älteren Nameservern liegen, lassen sich nur über die **Legacy-API** ändern (Kundennummer, Legacy-API-Key und API-Passwort, unter _Legacy-API-Keys_). netcup will sie abschalten; bis dahin gib beides an, und das Panel nimmt pro Domain die passende API. Die Zonenseite zeigt, welche es genommen hat.

```sh
docker run -d --name netcup-ccp -p 127.0.0.1:8080:8080 --read-only \
  -e ADMIN_PASSWORD_FILE=/run/secrets/admin_password \
  -e NETCUP_API_KEY_FILE=/run/secrets/api_key \
  -v "$PWD/secrets:/run/secrets:ro" \
  ghcr.io/motom001/netcup-ccp:next
```

Mit Legacy-API zusätzlich `NETCUP_CUSTOMER_NUMBER=10001`, `NETCUP_LEGACY_API_KEY_FILE=…` und `NETCUP_API_PASSWORD_FILE=…`.

![Kundenkonto mit API-Key und optionaler Legacy-API (Demo)](docs/screenshots/account-form.png)

netcup erlaubt 180 Anfragen pro Minute und Kundenkonto, gezählt über alle Programme, die seine Keys nutzen. Das Panel bleibt deutlich darunter (höchstens 120 eigene), fragt netcup während des DNS-Status höchstens alle 20 s nach den Einträgen einer Zone und wartet nach einer Ablehnung wegen des Limits eine Minute, statt nachzufragen. „Verbindung testen“ sagt, wie viele Anfragen in der letzten Minute vom Panel selbst kamen.

Mehrere Konten und docker compose: siehe [compose.example.yml](compose.example.yml).

### Daten auf einem NAS behalten (Synology und andere)

Binde einen Ordner unter `/data` ein (`-v /volume1/docker/netcup-ccp:/data`); das Panel legt dann dort ab, was du in ihm einrichtest, `DATA_DIR` ist nicht nötig. Um Rechte musst du dich nicht kümmern: Der Container startet nur kurz als root, lässt das Panel als **Besitzer dieses Ordners** laufen (oder als `PUID`/`PGID`, wenn gesetzt), übernimmt, was darin root gehört, und gibt root dann endgültig ab (wie bei Ablago). Kann das Panel trotzdem nicht schreiben (schreibgeschützt eingebunden, Netzwerkfreigabe mit root_squash, unpassendes `--user`), stürzt es nicht ab: Es startet flüchtig, und die Übersicht sagt, warum und was hilft.

![Hinweis bei nicht beschreibbarem Datenordner](docs/screenshots/data-dir-notice.png)

## Einstellungen

Jedes Geheimnis darf auch aus einer Datei kommen: `_FILE` an den Namen hängen und den Pfad angeben.

| Variable                                              | Bedeutung                                                                                                                                                                     |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                | Standard `8080`                                                                                                                                                               |
| `ADMIN_PASSWORD`                                      | Anmeldung am Panel; ohne ist das Panel offen (die Übersicht warnt)                                                                                                            |
| `READ_TOKEN`                                          | erlaubt einem anderen Programm das Lesen mit `Authorization: Bearer <Token>` (mindestens 24 Zeichen), etwa dem Paket `netcup_ccp` von CustosHome; siehe unten                 |
| `PUID`, `PGID`                                        | Benutzer und Gruppe, als die das Panel läuft; ohne sie der Besitzer des eingebundenen Datenordners, sonst 1000:1000                                                           |
| `DATA_DIR`                                            | wo im Panel angelegte Konten und Domains liegen; ohne ist der Container flüchtig                                                                                              |
| `NETCUP_DEMO`                                         | `true` fügt zwei erfundene Konten hinzu                                                                                                                                       |
| `NETCUP_API_KEY`                                      | ein Kundenkonto: sein Key der REST-API (64 Zeichen)                                                                                                                           |
| `NETCUP_CUSTOMER_NUMBER`                              | seine Kundennummer (nur Legacy-API)                                                                                                                                           |
| `NETCUP_LEGACY_API_KEY`, `NETCUP_API_PASSWORD`        | seine Legacy-API-Schlüssel; ein kürzerer `NETCUP_API_KEY` neben `NETCUP_API_PASSWORD` gilt als Legacy-Key                                                                     |
| `NETCUP_DOMAINS`                                      | weitere Domains, durch Komma getrennt (die REST-API listet die Domains des Kontos selbst)                                                                                     |
| `NETCUP_NAME`                                         | Name im Kontowechsler                                                                                                                                                         |
| `NETCUP_SCP_REFRESH_TOKEN`                            | ein SCP-Offline-Token statt Verbinden im Panel (neuere, die das Panel bekommt, behält es)                                                                                     |
| `NETCUP_ACCOUNTS`                                     | mehrere Konten: `private,family`, dann `NETCUP_PRIVATE_CUSTOMER_NUMBER`, `NETCUP_FAMILY_API_KEY` …                                                                            |
| `DNS_RESOLVERS`                                       | öffentliche Resolver, die der DNS-Status fragt, `Name=Adresse,…` (Standard Google, Cloudflare, Quad9, OpenDNS)                                                                |
| `NETCUP_SITES`                                        | zu überwachende Websites, mit Komma getrennt (`https://`, wenn kein Schema dasteht); im Panel lassen sich weitere hinzufügen                                                  |
| `SITE_CHECK_MINUTES`                                  | Minuten zwischen den Website-Prüfungen, Standard `15`; `0` prüft nur auf Anforderung                                                                                          |
| `NETCUP_WEB_PLESK_URL`, `_USER`, `_PASSWORD`, `_NAME` | ein Plesk des Webhostings (und `NETCUP_MAIL_PLESK_…` für Mail): Adresse und optional Login; weitere als `NETCUP_WEB_PLESK_2_URL` … `_9_`; lässt sich auch im Panel hinzufügen |

Konten aus der Umgebung sind im Panel fest (nur weitere Domains lassen sich ergänzen). Im Panel angelegte Konten liegen in `DATA_DIR/accounts.json` (Rechte 0600), ohne `DATA_DIR` nur bis zum nächsten Neustart. Schlüssel gehen nie zurück an den Browser.

## Lesen aus anderen Programmen (CustosHome)

Mit `READ_TOKEN` (mindestens 24 zufällige Zeichen, z. B. `openssl rand -hex 32`) darf ein anderes Programm mit `Authorization: Bearer <Token>` lesen: die Kundenkonten (`GET /api/netcup-accounts`), Domains und Zonen mit Veröffentlichungsstand und Mail-Check (`/api/dns/…`), Server (`/api/servers/<Konto>`), Websites (`/api/sites/<Konto>`) und den Zustand des Containers. Sonst nichts: keine Plesk-Anmeldungen, keine SCP-Anmeldung, keine Änderung; jede andere Methode oder jeder andere Pfad wird mit 403 abgelehnt, ein falsches Token mit 401. Das Paket `netcup_ccp` von CustosHome beantwortet damit Fragen zu Domains, DNS und Servern.

## DNS-Einträge ändern

„Einträge bearbeiten“ macht aus der Tabelle ein Formular. „Vorschau“ lässt den Server die Liste mit den Einträgen vergleichen, die gerade bei netcup liegen, und zeigt jede Änderung (neu, geändert, gelöscht); erst „An netcup senden“ schickt sie ab, in einem Aufruf von `updateDnsRecords`. Hat sich die Zone bei netcup seit der Vorschau geändert, geht nichts raus und das Panel bittet ums Neuladen. Einträge werden vorher geprüft (A braucht IPv4, AAAA IPv6, MX und SRV eine Priorität, kein CNAME auf `@` …).

![Vorschau von DNS-Änderungen](docs/screenshots/dns-preview.png)

### Wo eine Änderung schon angekommen ist

Unter den Einträgen zeigt „Veröffentlichung“ für jede Eintragsgruppe, wie weit sie ist: **in der Warteschlange** (netcup hat sie, markiert sie aber noch nicht als aktiv), **bei netcup gespeichert**, **auf den netcup-Nameservern** (jeder Nameserver der Zone antwortet so, direkt gefragt; ihre SOA-Seriennummern stehen neben der von netcup) und **weltweit sichtbar** (auch die öffentlichen Resolver antworten so). Nach einer Änderung stehen die geänderten Gruppen oben, und das Panel prüft alle fünf Sekunden neu, bis sie weltweit sichtbar sind; es sagt auch, wann Caches sie spätestens haben (Sendezeit plus TTL der Zone). Mit der Maus über einem Punkt siehst du, was ein Server geantwortet hat. „Extern prüfen“ öffnet die Gruppe auf dnschecker.org (Resolver weltweit), mit dem Sollwert, wenn es genau einen gibt.

Die Prüfung fragt DNS-Server direkt, der Container braucht also ausgehendes DNS (UDP und TCP Port 53). Andere Typen als A, AAAA, CNAME, MX, TXT, NS, SRV und CAA stehen als „nicht geprüft“ da. Wildcards werden mit einem erfundenen Namen darunter geprüft.

![Veröffentlichungsstatus einer DNS-Änderung (Demo)](docs/screenshots/dns-status.png)

## Ansichten

| Übersicht                                   | Kundenkonten                                   |
| ------------------------------------------- | ---------------------------------------------- |
| ![Übersicht](docs/screenshots/overview.png) | ![Kundenkonten](docs/screenshots/accounts.png) |

| Server (Demo)                           | Handy                                                |
| --------------------------------------- | ---------------------------------------------------- |
| ![Server](docs/screenshots/servers.png) | ![DNS auf dem Handy](docs/screenshots/phone-dns.png) |

## Server

Die Server kommen aus netcups Server Control Panel (SCP-REST-API). Es hat eine eigene Anmeldung: Auf der Seite des Kundenkontos öffnet „Mit dem Server Control Panel verbinden“ die Anmeldeseite von netcup mit einem Code. Du meldest dich dort mit deiner Kundennummer an und bestätigst, und das Panel bekommt ein Offline-Token, nie dein Passwort. Die Serverliste zeigt dann Zustand, Laufzeit, IP-Adressen, Kerne, Arbeitsspeicher und Speicher jedes Servers. Starten, Herunterfahren (ACPI), Neu starten (hart) und Ausschalten (hart) fragen vorher nach und verfolgen netcups Task, bis er fertig ist.

Das Token bleibt gültig, solange es mindestens alle 30 Tage genutzt wird; das Panel nutzt es einmal am Tag. netcup kann bei jeder Nutzung ein neues ausgeben: Das Panel behält das neueste in `DATA_DIR/accounts.json`, ohne `DATA_DIR` nur im Speicher (dann nach einem Neustart neu verbinden oder eins als `NETCUP_SCP_REFRESH_TOKEN` mitgeben). „Trennen“ beendet die Anmeldung auch bei netcup. Ist in den REST-API-Einstellungen des SCP eine IP-Freigabeliste gesetzt, muss die öffentliche Adresse des Containers darauf stehen.

## Prüfungen

Unter „Prüfungen“ (unten, neben dem Container) behält das Panel im Blick, was netcup nicht zeigt: Websites mit ihren Zertifikaten und die E-Mail-Einstellungen jeder Domain.

### Websites und Zertifikate

„Websites und Zertifikate“ überwacht die Adressen, die du pro Kundenkonto einträgst (im Panel oder per `NETCUP_SITES`): je ein GET, ohne Weiterleitungen zu folgen, alle 15 Minuten im Hintergrund und beim Öffnen der Seite. Es zeigt Statuscode und Antwortzeit, Ablaufdatum, Resttage und Aussteller des Zertifikats und seit wann eine Website so ist, wie sie ist. Eine Website, die nicht antwortet, mit 5xx antwortet oder ein abgelaufenes oder nicht vertrauenswürdiges Zertifikat hat (auch mit falschem Hostnamen), ist rot. Ein Zertifikat mit weniger als 14 Tagen Restlaufzeit, eine 4xx-Antwort oder reines http ist gelb. Rote Websites und bald ablaufende Zertifikate stehen auch in der Übersicht. „Domains übernehmen“ trägt `https://<domain>/` für jede Domain des Kontos ein. Die Ergebnisse liegen nur im Speicher.

![Websites (Demo)](docs/screenshots/sites.png)

### E-Mail-Check

Der „E-Mail-Check“ fragt den ersten öffentlichen Resolver, wie fremde Mailserver die Domain sehen: **MX** (wohin E-Mails gehen), **SPF** (ein Eintrag, endet auf `-all` oder `~all`, höchstens 10 DNS-Abfragen), **DKIM** (ein Schlüssel unter einem der üblichen Selektoren wie `default`, den Plesk nutzt), **DMARC** (ein Eintrag unter `_dmarc` mit Richtlinie und Berichtsadresse) und, über die CCP-API, **DNSSEC**. Jede Prüfung bekommt ein Urteil und die gefundenen Werte.

![E-Mail-Check einer Domain (Demo)](docs/screenshots/mail-check.png)

## Webhosting

netcups Webhosting hat keine API (die Plesk-API ist gesperrt). Deshalb gibt es unter „Webhosting“ Links: beliebig viele Web- und Mail-Plesk-Zugänge pro Kundenkonto, einer pro Hosting-Paket (Name, Adresse der Plesk-Anmeldeseite und optional der Login; im Panel hinzugefügt oder als `NETCUP_WEB_PLESK_URL` / `NETCUP_MAIL_PLESK_URL`, `…_2_URL` …) sowie CCP und SCP von netcup.

Die Direktanmeldung des CCP (`rsession_init.php` mit einer Sitzung, die netcup erzeugt) lässt sich nicht nachbauen. Stattdessen kann das Panel einen Plesk-Login aufbewahren und dich anmelden, indem es das Login-Formular von Plesk (`login_up.php`) abschickt: „Angemeldet öffnen“ holt beim Container eine Einmal-Seite, eine Minute gültig und nur einmal ausgeliefert, die Benutzername und Passwort direkt an Plesk weiterschickt. Das Passwort steht nie in der Kontoansicht, nur in dieser Seite. Ohne hinterlegten Login öffnet „Öffnen“ einfach die Anmeldeseite von Plesk. Hat ein Login mehrere Plesk-Konten, wechselt eine optionale Plesk-Konto-ID (die Zahl hinter `/switch/id/` im Auto-Login-Link des CCP) nach der Anmeldung dorthin.

![Webhosting (Demo)](docs/screenshots/hosting.png)

## Wie es weitergeht

1. Anmeldung über `@basis-app/server`, sobald es auf npm ist.
2. Mehr aus dem SCP: Snapshots, Rettungssystem, Reverse-DNS, Messwerte.

Entscheidungen und offene Fragen: [ADR 0001](docs/adr/0001-architecture.de.md).

## Entwickeln

```sh
npm install
npm run dev:server   # API mit Demo-Daten auf :8080
npm run dev          # Browser-Teil mit Hot Reload auf :5173
npm run check        # Format, Typen, Tests, Build
```

## Lizenz

[Apache-2.0](LICENSE). netcup ist eine Marke der netcup GmbH; dieses Projekt steht in keiner Verbindung zu ihr.
