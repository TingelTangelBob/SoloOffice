/**
 * Heutiges Kalenderdatum (YYYY-MM-DD) in der Zeitzone des Unternehmens.
 *
 * `new Date().toISOString().slice(0, 10)` liefert den UTC-Tag. In Deutschland
 * ist das zwischen 00:00 und 01:00 bzw. 02:00 Uhr noch der Vortag. Oberfläche,
 * Demo und Server nutzen deshalb dieselbe Berechnung mit der Unternehmenszeitzone.
 */
export const DEFAULT_TIME_ZONE = 'Europe/Berlin';

export function calendarToday(timeZone, now = new Date()) {
  for (const zone of [timeZone, DEFAULT_TIME_ZONE]) {
    if (!zone) continue;
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(now).map(part => [part.type, part.value]));
      return `${parts.year}-${parts.month}-${parts.day}`;
    } catch {
      // Ungültige Zeitzone: mit der Standardzone weitermachen.
    }
  }
  return now.toISOString().slice(0, 10);
}
