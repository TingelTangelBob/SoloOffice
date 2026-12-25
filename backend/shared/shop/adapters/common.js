/** Betrag aus einer Shop-Meldung („12.50“) in Cent; auch negative Beträge. */
export function toCents(value) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? Math.round(Number(`${number.toFixed(6)}e2`)) : 0;
}

/**
 * Shops runden Steuern je Position oder je Bestellung. Bleibt dadurch ein kleiner Rest,
 * wandert er in die größte Position. Größere Abweichungen heißen, dass etwas fehlt.
 */
export function settleRounding(lines, totalCents) {
  const difference = totalCents - lines.reduce((sum, line) => sum + line.totalCents, 0);
  if (difference === 0 || !lines.length || Math.abs(difference) > lines.length) return lines;
  const index = lines.reduce((best, line, position) => line.totalCents > lines[best].totalCents ? position : best, 0);
  if (lines[index].totalCents + difference < 0) return lines;
  return lines.map((line, position) => position === index ? { ...line, totalCents: line.totalCents + difference } : line);
}

/** Steuersatz aus Netto und Steuer, wenn der Shop keinen nennt. */
export function guessRate(netCents, taxCents) {
  if (taxCents === 0) return 0;
  const exact = taxCents / netCents * 100;
  const usual = [19, 7].find(rate => Math.abs(netCents * rate / 100 - taxCents) <= 1.5);
  return usual ?? Math.round(exact * 100) / 100;
}

export const joined = (...parts) => parts.map(part => String(part ?? '').trim()).filter(Boolean).join(' ');
