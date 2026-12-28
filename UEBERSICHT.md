# Dienstplaner – Übersicht

**Adresse der App:** https://syuux77.github.io/dienstplan/

Dienstplan-App für eine Pflegestation (3 Schichten, TVöD-K, Feiertage Sachsen). Läuft komplett im Browser, ohne Server und ohne Anmeldung.

## Wer macht was
| Wer | Aufgabe | Im Restaurant |
|---|---|---|
| Claude | Schreibt den Code und legt jede Änderung bei GitHub ab | Koch, der Rezepte schreibt |
| GitHub | Bewahrt den Code auf und stellt die App über GitHub Pages bereit | Rezeptbuch und Küche |
| Dein Browser | Speichert alle Plandaten (nur auf diesem Gerät) | Vorratskammer |

Im Repository liegen **keine Plandaten**, nur der Programmcode. Neue App-Versionen ändern nichts an deinen gespeicherten Daten.

## Wichtig
- Daten liegen nur im Browser des Laptops. Browserdaten löschen = Daten weg. **Regelmäßig unter „Daten“ eine Sicherungsdatei speichern.**
- Nur Kürzel (z. B. P12, Herr Hu), keine Klarnamen, keine Gründe für Abwesenheiten.
- Auch Kürzel gelten rechtlich als personenbezogen. Echten Einsatz mit Datenschutzbeauftragtem und Personalrat/Betriebsrat abstimmen.
- Regelwerte sind Beispielwerte, bis die echte Dienstvereinbarung eingetragen ist. Keine Rechtsberatung.

## Kosten / Grenzen
- GitHub Pages: kostenlos für öffentliche Repositories. Öffentlich ist nur der Code.

## Aufbau
- `index.html`, `css/app.css` – Oberfläche
- `css/tokens.css`, `DESIGN.md` – Designsystem: Farben, Schrift, Abstände, Bausteine und ihre Regeln
- `js/data.js` – Datenmodell, Speicher, Feiertage
- `js/rules.js` – Regel-Prüfung (Gesetz, Tarif, Dienstvereinbarung, Profile, Besetzung)
- `js/generator.js` – Plan-Vorschlag
- `js/app.js` – Bildschirme und Bedienung
- `js/demo.js` – Beispieldaten (erfundene Kürzel)
- `vendor/xlsx.bundle.js` – Excel-Export (xlsx-js-style, Apache-2.0)

## Verlauf
- 29.11.2026: Version 1.0 – Monatsplan mit Live-Prüfung, Vorschlag, Mitarbeitende, Regeln, Excel (Kopieren/.xlsx), Druck, Sicherung

- 28.12.2026: Version 1.1 – Fehlerbehebungen: Ein-/Austrittsdatum statt Archiv, automatische Zwischenstände, Schutz bei beschädigten Daten und mehreren Tabs, Prüfung gegen den Folgemonat, Stundensaldo über Monate, Soll bei Samstagsfeiertagen und am 24./31.12., Neuverteilen mit Erhalt der von Hand gesetzten Dienste

- 28.12.2026: Version 1.2 – einheitliches Designsystem in allen Bereichen, Fehler und Hinweise auch ohne Farbe erkennbar, Meldungen verdecken die Besetzung nicht mehr
- 28.12.2026: Version 1.3 – Monatsplan dichter und mit Mehrfachauswahl, Kopieren und Prüfliste zum Durchgehen; eigene Erfassung für Wünsche und Urlaub; drei Varianten im Vergleich; Abtippen Person für Person mit Haken

## Nächste Schritte
- Echte Dienstvereinbarung eintragen (Werte unter „Regeln“)
- Mindestbesetzung und Schichtzeiten der Station prüfen
- Optional: Ersatzruhetag nach Sonntagsdienst, Zusatzurlaub-Prognose

## Wenn etwas nicht funktioniert
1. Seite neu laden (Strg + F5).
2. Screenshot der Fehlermeldung an Claude schicken.
3. Daten weg? Unter „Daten“ → „Sicherung laden“ die letzte Sicherungsdatei einspielen.
