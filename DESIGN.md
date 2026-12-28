# Designsystem Dienstplaner

Standard für jede Änderung an der Oberfläche. Ziel: ein ruhiges, dichtes Arbeitswerkzeug für den Desktop, in dem der Dienstplan die einzige bunte Fläche ist.

## Grundsätze
1. **Der Plan hat Vorrang.** Kräftige Farbe gehört den Diensten und den Fehlern. Alles andere bleibt weiß, grau oder blau.
2. **Eine Hauptaktion pro Ansicht.** Nur ein blauer Knopf, er zeigt den nächsten Schritt.
3. **Nie nur Farbe.** Dienste tragen ihren Buchstaben, Fehler ein Ausrufezeichen, Hinweise eine gepunktete Linie.
4. **Dicht, aber treffbar.** Klickflächen sind mindestens 24 × 24 Pixel groß.
5. **Tastatur zuerst.** Was mit der Maus geht, geht auch mit Tasten. Der Fokus bleibt sichtbar.

## Werte
`css/tokens.css` ist die einzige Quelle. In `css/app.css` und `js/app.js` stehen keine festen Farben, Schriftgrößen, Rundungen oder Abstände. `npm test` prüft das, dazu die Kontraste.

| Bereich | Regel |
|---|---|
| Schrift | Segoe UI, sonst Systemschrift. 14 px für Text, 12 px für Beschriftungen, 11 px nur im Raster, 16, 20 und 24 px für Überschriften |
| Schriftstärke | 400 für Text, 600 für Beschriftungen und Knöpfe, 700 für Überschriften und Kürzel |
| Abstände | 2, 4, 8, 12, 16, 24, 32 px |
| Rundungen | 4 px im Raster, 8 px für Bedienelemente, 12 px für Karten und Dialoge, rund für Status |
| Bedienhöhe | 36 px, in Listen 28 px |
| Tiefe | Karten haben Linien, keinen Schatten. Schatten nur für Dialoge und den aktiven Umschalter |

## Farben mit fester Bedeutung
- Blau: Handlung, Auswahl, Fokus. Nie für einen Zustand.
- Rot: Regel verletzt, muss weg. Auch für Löschen.
- Bernstein: bitte prüfen, darf bleiben.
- Grün: erledigt oder in Ordnung. Urlaub hat ein eigenes, helleres Grün.
- Früh gelb, Spät orange, Nacht blauviolett, jeweils auch in der Helligkeit unterscheidbar. Der Excel-Export nutzt dieselben Werte (`CODE_COLORS` in `js/data.js`).

## Bausteine
| Baustein | Klasse | Wann |
|---|---|---|
| Knopf | `.btn`, dazu `.primary`, `.danger`, `.small`, `.lg` | Aktionen. Beschriftung ist ein Verb: „Eintragen“, nicht „OK“ |
| Umschalter | `.seg` | 2 bis 4 Möglichkeiten, die sich ausschließen |
| Eingabefeld | `label.field` | Beschriftung immer darüber, nie nur als Platzhalter |
| Karte | `.card` | Zusammengehörige Einstellungen. Keine Karte in einer Karte |
| Kennzahl | `.kpi` | Eine Zahl mit kurzer Beschriftung |
| Status | `.chip` | Kurzer Zustand, höchstens drei Wörter |
| Hinweisfläche | `.banner` | Erklärung, die stehen bleibt |
| Meldung | `.toast` | Bestätigung nach einer Aktion, oben rechts, verschwindet von selbst |
| Kürzel | `.code` | Dienst oder Abwesenheit außerhalb des Plans |
| Planraster | `table.plan` | Der Monatsplan. Felder 24 px hoch, Auswahl blau umrandet, vom Vorschlag geändert mit blauer Kante |
| Prüfhinweis | `.issue` | Fehler oder Hinweis in der Seitenleiste |
| Statuszeile | `.stats` | Kennzahlen neben dem Monat, wenn der Platz dem Plan gehört |
| Aufklappmenü | `details.menu` | Seltene Aktionen hinter „⋯“ |

## Texte
Du-Form, kurze Sätze, deutsche Fachbegriffe der Station. Eine Meldung sagt, was passiert ist und was als Nächstes zu tun ist: „Urlaub eingetragen. 2 Dienste sind jetzt frei, bitte Besetzung prüfen.“

## Neues ergänzen
Erst prüfen, ob ein vorhandener Baustein reicht. Fehlt ein Wert, kommt er in `css/tokens.css` und bekommt hier eine Regel.
