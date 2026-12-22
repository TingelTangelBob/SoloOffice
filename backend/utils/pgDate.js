/**
 * Liest ein PostgreSQL-DATE als Zeitpunkt, der in der Zeitzone des Servers und
 * in UTC auf denselben Kalendertag fällt.
 *
 * Der Standardparser von `pg` nimmt Mitternacht in der Zeitzone des Servers.
 * Mit TZ=Europe/Berlin wird daraus in JSON (UTC) der Vortag, sichtbar im Editor,
 * in CSV-Dateien und in der E-Rechnung. Unter UTC ändert sich nichts.
 * Andere Angaben (z. B. `infinity`) liefern null, dann gilt der Standardparser.
 */
export function parsePgDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  if (year < 100) return null;
  // Östlich von UTC ist UTC-Mitternacht der spätere Zeitpunkt, westlich die lokale.
  return new Date(Math.max(Date.UTC(year, month - 1, day), new Date(year, month - 1, day).getTime()));
}
