/**
 * Gemeinsamer Rechenkern für Abschreibungen (AfA) des Anlagenverzeichnisses.
 * Wird von Backend (Steuerprognose) und Frontend (Anlagenverzeichnis, EÜR) genutzt.
 *
 * Methoden:
 * - linear:  § 7 EStG, monatsgenau (Anschaffungsmonat zählt voll). Bei Abgang zählen die Monate
 *            bis einschließlich Abgangsmonat; der Restbuchwert wird im Abgangsjahr als `residual`
 *            Aufwand.
 * - gwg:     § 6 Abs. 2 EStG, Sofortabzug im Anschaffungsjahr.
 * - pool:    § 6 Abs. 2a EStG Sammelposten, 20 % je Jahr über 5 Jahre ab Anschaffungsjahr,
 *            ganzjährig; ein Abgang ändert nichts.
 * - digital: BMF 26.02.2021 / 22.02.2022, Nutzungsdauer 1 Jahr, voller Abzug im Anschaffungsjahr.
 *
 * Alle Beträge in Euro, auf Cent gerundet. Die Jahreswerte werden aus kumulierten Centbeträgen
 * abgeleitet, damit die Summe aller Jahre nie die Anschaffungskosten übersteigt.
 */

export const DEPRECIATION_METHODS = Object.freeze(['linear', 'gwg', 'pool', 'digital']);
export const GWG_LIMIT = 800;
export const POOL_MIN_EXCLUSIVE = 250;
export const POOL_LIMIT = 1000;
const POOL_YEARS = 5;

function parseDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return match ? { year: Number(match[1]), month: Number(match[2]) } : null;
}

const toCents = value => Math.round((Number(value) || 0) * 100);

/**
 * @param {object} asset
 * @param {number} year
 * @returns {{ amount: number, months: number, residual: number }}
 */
export function depreciationForYear(asset, year) {
  const none = { amount: 0, months: 0, residual: 0 };
  const start = parseDate(asset?.acquisitionDate);
  const costCents = toCents(asset?.acquisitionCost);
  if (!start || costCents <= 0 || !Number.isInteger(year) || year < start.year) return none;
  const method = DEPRECIATION_METHODS.includes(asset.depreciationMethod) ? asset.depreciationMethod : 'linear';

  if (method === 'gwg' || method === 'digital') {
    return year === start.year ? { amount: costCents / 100, months: 0, residual: 0 } : none;
  }
  if (method === 'pool') {
    const cumulative = y => Math.round(costCents * Math.min(Math.max(y - start.year + 1, 0), POOL_YEARS) / POOL_YEARS);
    const amountCents = cumulative(year) - cumulative(year - 1);
    return amountCents > 0 ? { amount: amountCents / 100, months: 12, residual: 0 } : none;
  }

  const lifeMonths = Math.max(1, Math.round((Number(asset.usefulLifeYears) || 1) * 12));
  const disposal = asset.disposalDate ? parseDate(asset.disposalDate) : null;
  if (disposal && year > disposal.year) return none;
  const monthsThrough = (y, endMonth) => Math.max(0, (y - start.year) * 12 + endMonth - start.month + 1);
  const cumulativeCents = (y) => {
    const through = disposal && y >= disposal.year ? monthsThrough(disposal.year, disposal.month) : monthsThrough(y, 12);
    return Math.round(costCents * Math.min(through, lifeMonths) / lifeMonths);
  };
  const monthsEnd = disposal && year === disposal.year ? disposal.month : 12;
  const monthsStart = year === start.year ? start.month : 1;
  const monthsInYear = Math.max(0, Math.min(monthsThrough(year, monthsEnd), monthsEnd - monthsStart + 1));
  const months = Math.min(monthsInYear, Math.max(0, lifeMonths - monthsThrough(year - 1, 12)));
  const amountCents = cumulativeCents(year) - cumulativeCents(year - 1);
  const residualCents = disposal && year === disposal.year ? costCents - cumulativeCents(year) : 0;
  return { amount: amountCents / 100, months, residual: residualCents / 100 };
}

/**
 * Summe aus AfA und Restbuchwert-Aufwand aller Anlagen im Jahr.
 * @param {object[]} assets
 * @param {number} year
 */
export function depreciationTotalForYear(assets, year) {
  const cents = (assets || []).reduce((sum, asset) => {
    const { amount, residual } = depreciationForYear(asset, year);
    return sum + Math.round(amount * 100) + Math.round(residual * 100);
  }, 0);
  return cents / 100;
}
