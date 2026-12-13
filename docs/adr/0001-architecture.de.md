# ADR 0001: Das Panel als ein Container auf basis-app

[English](0001-architecture.md) · **Deutsch**

- **Status:** vorgeschlagen
- **Datum:** 2026-12-12

## Kontext

Das Kundencontrolpanel (CCP) von netcup ist für Alltägliches wie einen DNS-Eintrag umständlich und kennt pro Anmeldung nur ein Kundenkonto. Jo und Kim (Personas) wollen ein eigenes Panel zu Hause: ein Container, Schlüssel beim Start mitgegeben, mehrere Kundenkonten, Aussehen und Verhalten wie die anderen Apps der Familie. Thomas hat am 2026-12-12 entschieden: MVP zuerst, mit Container und Oberfläche beginnen, die Anmeldung kann später kommen.

## Entscheidungen

### 1. Aufgebaut auf basis-app von npm

Der Browser-Teil nutzt `@basis-app/ui` (Tokens, Bausteine, drei Spalten) und `@basis-app/workbench` (Rahmen, Bereiche, Übersicht, Suche, Handy-Schritte) so, wie sie auf npm liegen. `@basis-app/server` (Konten, zweiter Faktor, OAuth) ist noch nicht auf npm; bis dahin gibt es eine kleine Übergangs-Anmeldung (Entscheidung 5). Aus basis-app wird nichts kopiert.

### 2. Ein Node-Prozess, kein Framework

Der Server ist schlichtes `node:http` mit einem Web-`Request` → `Response`-Handler, wie in ADR 0001 von basis-app. Er liefert den gebauten Browser-Teil (Vite, React) und eine JSON-API unter `/api` aus. Ein Image, ein Prozess, keine Datenbank.

### 3. Konfiguration über die Umgebung, standardmäßig flüchtig

Alles Nötige kommt aus Umgebungsvariablen; jedes Geheimnis darf aus einer Datei kommen (`<NAME>_FILE`, Docker- und Podman-Secrets), damit es nicht in `docker inspect` steht. Ohne `DATA_DIR` schreibt der Container nichts und läuft mit schreibgeschütztem Dateisystem. Mit `DATA_DIR` auf einem Volume behält er, was im Panel angelegt wurde (`accounts.json`, Rechte 0600).

| Woher ein Kundenkonto kommt | Im Panel änderbar                                  |
| --------------------------- | -------------------------------------------------- |
| Umgebung (`NETCUP_…`)       | nur weitere Domains                                |
| im Panel angelegt           | alles; liegt in `DATA_DIR` oder im Arbeitsspeicher |
| Demo (`NETCUP_DEMO=true`)   | nichts (erfundene Daten)                           |

Schlüssel gehen nie zurück an den Browser; er sieht höchstens die letzten vier Zeichen des API-Keys.

### 4. Mehrere Kundenkonten, ein Wechsler

Jedes Konto hat eigene Kundennummer und Schlüssel. Ein Wechsler in der Leiste über der Werkbank wählt das Konto (wie der Hauswechsel in DomusVox), gemerkt pro Browser. DNS und Server zeigen immer das gewählte Konto; sein Name steht über der Liste.

### 5. Übergangs-Anmeldung, bis @basis-app/server erscheint

`ADMIN_PASSWORD` schaltet eine Anmeldung für einen Admin ein: Sitzung im Arbeitsspeicher, Cookie HttpOnly und SameSite=Strict, nach Fehlversuchen gebremst, Änderungen nur von der eigenen Adresse des Panels. Ohne Passwort ist das Panel offen und die Übersicht warnt. Wird durch `@basis-app/server` (Konten, zweiter Faktor) ersetzt, sobald es auf npm ist.

Andere Programme (das Paket `netcup_ccp` von CustosHome) lesen mit einem Lese-Token (`READ_TOKEN`, `Authorization: Bearer`), nicht mit dem Cookie: Ihre Laufzeit sendet keine Cookies. Das Token darf nur GET auf eine feste Liste von Pfaden (Konten, Domains, Zonen, Server, Websites, Container); Plesk-Anmeldungen, die SCP-Anmeldung und jede Änderung bleiben der Anmeldung im Panel vorbehalten.

### 6. Nur die offiziellen APIs von netcup

| API                                     | Wofür                                                          | Anmeldung                                                                                                  |
| --------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| REST-API (`api.netcup.com/v1`, OpenAPI) | Domains; DNS von Domains auf CloudDNS (Revisionen, Changesets) | ein API-Key als Bearer-Token, keine Sitzung                                                                |
| CCP-API (JSON, Legacy)                  | DNS von Domains, die noch nicht auf CloudDNS liegen            | Kundennummer, API-Key, API-Passwort; Sitzung 15 Minuten, vom Client erneuert und neu geöffnet              |
| SCP-REST-API (OpenAPI)                  | Server: Liste mit Live-Zustand, Start/Stopp über Tasks         | OpenID-Connect-Device-Flow; Offline-Refresh-Token, gültig, solange es mindestens alle 30 Tage genutzt wird |

Die REST-API listet die Domains eines Kunden mit `isDnsManaged`; nur die auf CloudDNS lassen sich über sie ändern. Pro Domain nimmt das Panel die REST-API, wenn es geht, sonst die CCP-API, bis netcup diese abschaltet. In der REST-API liegen die Einträge in Revisionen: Das Panel zeigt die neueste Revision, die kein Entwurf ist, und schickt eine Änderung als ein Changeset mit `autoCommit` und `strict` (ein geänderter Eintrag wird gelöscht und mit seiner TTL neu angelegt; ein neuer bekommt die TTL, die die meisten Einträge der Zone haben). netcup erlaubt 180 Anfragen pro Minute und Kundenkonto über alle Programme; das Panel zählt seine eigenen pro Konto, stoppt sich bei 120 und wartet eine Minute, nachdem netcup abgelehnt hat. Rechnungen, Verträge und Bestellungen haben keine API und bleiben draußen; das CCP auszulesen kommt nicht in Frage.

### 7. Demo-Daten

`NETCUP_DEMO=true` fügt zwei erfundene Kundenkonten mit Zonen und Servern hinzu (nur reservierte Namen und Dokumentationsadressen). Screenshots, Tests und CI nutzen sie.

### 8. Rechte am Datenordner wie bei Ablago

Das Image startet nur kurz als root (`deploy/entry.sh`, dasselbe Verhalten wie das Image von Ablago, motom001/dms #1354 und #1466): Es wählt den Benutzer (PUID/PGID, sonst den Besitzer des eingebundenen Datenordners, sonst 1000:1000, nie root), übernimmt, was im Ordner root gehört (mit PUID/PGID alles, was nicht ihnen gehört), und startet das Panel mit `setpriv --no-new-privs` als dieser Benutzer. Ein eingebundenes `/data` wird ohne `DATA_DIR` genutzt. `--user` geht weiterhin und ändert nichts. Kann das Panel trotzdem nicht schreiben, startet es flüchtig mit rotem Hinweis statt in einer Schleife abzustürzen.

Diese Startlogik ist in Ablago und hier gleich; braucht sie eine dritte App, gehört sie nach basis-app (z. B. ein gemeinsames Basis-Image oder ein Einstiegs-Skript in einem Paket).

### 9. DNS-Status durch direktes Fragen der Server

Die API von netcup sagt nur, ob ein Eintrag gespeichert ist (und seinen Zustand); über die Nameserver oder Caches sagt sie nichts. Deshalb findet das Panel die Nameserver der Zone (NS über den Resolver des Systems), fragt jeden direkt nach seiner SOA-Seriennummer und nach jeder Eintragsgruppe und fragt ein paar öffentliche Resolver (Standard Google, Cloudflare, Quad9, OpenDNS; `DNS_RESOLVERS` ändert sie). Der Stand einer Gruppe ist die erste Stufe, die noch nicht erreicht ist: Warteschlange → gespeichert → Nameserver → weltweit. Die letzte aus dem Panel gesendete Änderung bleibt pro Konto und Zone im Speicher, damit geänderte Gruppen oben stehen und „spätestens überall“ die Sendezeit plus TTL der Zone ist. Einfaches DNS über Port 53 mit Nodes Resolver: kein zusätzliches Paket, kein DNS-over-HTTPS-Dienst, der die Domains erfährt. Die Demo-Konten antworten aus dem Verlauf der Demo-Zone mit ein paar Sekunden Verzug pro Server, sodass man die Stufen ohne Internet verfolgen kann.

## Offene Fragen

- ~~SCP-Tokens in einem flüchtigen Container~~: entschieden. Das Panel meldet sich per Device-Flow an (Keycloak-Realm und öffentlicher Client `scp`, Scope `offline_access openid`), behält das neueste Refresh-Token, das netcup ausgibt, in `DATA_DIR` (ohne es im Speicher, vor einem aus `NETCUP_SCP_REFRESH_TOKEN`) und nutzt jedes Token einmal am Tag, damit keins nach 30 Tagen verfällt.
- **Gespeicherte Schlüssel verschlüsseln** in `DATA_DIR` mit einem Schlüssel aus der Umgebung (die geplante Verschlüsselung von basis-app, dort Issue #71).
- ~~DNS-Einträge ändern~~: erledigt, mit einer Vorschau, die der Server gegen die Einträge bei netcup erstellt, und einem Fingerabdruck, damit eine zwischenzeitlich geänderte Zone nicht überschrieben wird.
