/**
 * Nettobeträge zu Endpreisen in Cent. Die Summe ist der gerundete Nettobetrag der
 * Endsumme; den letzten Cent gleicht `agreedTotal` in der Dokumentrechnung aus.
 */
export function netPrices(grossCents, taxRate) {
  const total = grossCents.reduce((sum, value) => sum + value, 0);
  const target = Math.round(total * 100 / (100 + taxRate));
  const exact = grossCents.map(value => value * 100 / (100 + taxRate));
  const net = exact.map(Math.floor);
  const order = exact.map((value, index) => ({ index, rest: value - net[index] })).sort((a, b) => b.rest - a.rest || a.index - b.index);
  let missing = target - net.reduce((sum, value) => sum + value, 0);
  for (const { index } of order) { if (missing <= 0) break; net[index] += 1; missing -= 1; }
  return net;
}
