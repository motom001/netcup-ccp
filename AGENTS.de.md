# Arbeitsregeln für netcup-ccp

Die Regeln der Familie gelten auch hier: [basis-app/AGENTS.md](https://github.com/motom001/basis-app/blob/main/AGENTS.md) (Sprache, Commits, Branch-Namen, Issues, Releases, Kosten, gemeinsame Basis). Diese Datei ergänzt nur, was netcup-ccp eigen ist.

[English](AGENTS.md) · **Deutsch**

## Öffentliches Repository: nichts Echtes über netcup-Kunden

- Keine Kundennummern, API-Keys, API-Passwörter, SCP-Tokens, Session-IDs, HAR-Dateien oder aus dem echten CCP kopierte Antworten, keine echten Domains oder IP-Adressen: nicht im Code, in Tests, Issues, Screenshots oder Logs.
- Beispiele nutzen die Demo-Konten (`NETCUP_DEMO=true`): Kundennummern `10001`/`10002`, Domains unter `example.org`, `example.net`, `example.com`, Adressen aus `192.0.2.0/24`, `198.51.100.0/24` und `2001:db8::/32`.
- Screenshots entstehen nur mit den Demo-Konten.

## Nur offizielle APIs

Das Panel spricht mit netcup über die dokumentierten APIs: die CCP-API (JSON) und die SCP-REST-API. Kein Auslesen der CCP-Seiten. Was keine API hat (Rechnungen, Verträge, Bestellungen), bleibt draußen, bis netcup eine anbietet.

## Gemeinsame Basis

Bausteine, die Werkbank und, sobald auf npm, die Anmeldung kommen aus `@basis-app/*`. Was eine andere App auch brauchen könnte, gehört nach basis-app, nicht hierher.

## Personas

[docs/personas.de.md](docs/personas.de.md).

## Prüfungen

`npm run check` (Format, Typen, Tests, Build). Die CI baut außerdem den Container und fragt ihn mit Demo-Daten ab.
