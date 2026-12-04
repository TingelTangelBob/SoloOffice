/**
 * Erkennung und Behandlung von Anlagenkäufen, die zusätzlich als normale EÜR-Ausgabe gebucht wurden.
 * Die Anschaffungskosten laufen steuerlich nur über die AfA; die gezahlte abziehbare Vorsteuer bleibt
 * Betriebsausgabe im Zahlungsjahr. Eine verknüpfte Kaufbuchung wird deshalb nicht storniert, sondern
 * nur um den Anschaffungskostenanteil gekürzt (`assetPurchaseExclusion`).
 * Reines Modul ohne Abhängigkeiten, genutzt von Backend (Steuerprognose) und Frontend (EÜR, Anlagen).
 */

export const EXCLUDED_CATEGORIES = Object.freeze(['vat_payment', 'vat_refund', 'allowance']);
export const MATCH_DAYS_BEFORE = 45;
export const MATCH_DAYS_AFTER = 60;
const TOLERANCE_RATE = 0.01;
const TOLERANCE_MIN = 0.02;
const VAT_RATES = [1.19, 1.07];

const toCents = value => Math.round((Number(value) || 0) * 100);
const dayNumber = (value) => {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : Math.floor(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86400000);
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return match ? Math.floor(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86400000) : null;
};

/** Kann diese Buchung überhaupt ein Anlagenkauf sein (aktive Ausgabe, keine USt-Zahlung/Pauschale/Dauerausgabe)? */
export function isAssetPurchaseCandidateEntry(entry) {
  if (!entry || entry.entryType !== 'expense') return false;
  if ((entry.status || 'active') !== 'active') return false;
  if (EXCLUDED_CATEGORIES.includes(entry.category)) return false;
  if (entry.sourceType === 'recurring_expense') return false;
  return true;
}

/** Kleinste Betragsabweichung (in Cent) zwischen den Anschaffungskosten und den möglichen Beträgen der Buchung; null = passt nicht. */
function amountDeviationCents(asset, entry) {
  const cost = toCents(asset.acquisitionCost);
  if (cost <= 0) return null;
  const tolerance = Math.max(Math.round(cost * TOLERANCE_RATE), Math.round(TOLERANCE_MIN * 100));
  const gross = Number(entry.amount) || 0;
  const options = [gross];
  if (entry.netAmount != null && Number.isFinite(Number(entry.netAmount))) options.push(Number(entry.netAmount));
  for (const rate of VAT_RATES) options.push(Math.round(gross / rate * 100) / 100);
  let best = null;
  for (const option of options) {
    const deviation = Math.abs(toCents(option) - cost);
    if (deviation <= tolerance && (best === null || deviation < best)) best = deviation;
  }
  return best;
}

/**
 * @param {Array<object>} assets Anlagen (id, name, acquisitionDate, acquisitionCost, purchaseEuerEntryId)
 * @param {Array<object>} entries EÜR-Buchungen
 * @param {{ smallBusiness?: boolean }} [options]
 * @returns {Array<{ assetId: string, entryId: string, reason: string }>}
 */
export function findAssetPurchaseCandidates(assets, entries, options = {}) {
  const linkedEntries = new Set((assets || []).map(asset => asset.purchaseEuerEntryId).filter(Boolean));
  const pool = (entries || []).filter(entry => entry?.id && !linkedEntries.has(entry.id) && isAssetPurchaseCandidateEntry(entry));
  const proposals = [];
  for (const asset of assets || []) {
    if (!asset?.id || asset.purchaseEuerEntryId) continue;
    const acquired = dayNumber(asset.acquisitionDate);
    if (acquired === null) continue;
    for (const entry of pool) {
      const booked = dayNumber(entry.entryDate);
      if (booked === null) continue;
      const diff = booked - acquired;
      if (diff < -MATCH_DAYS_BEFORE || diff > MATCH_DAYS_AFTER) continue;
      const deviation = amountDeviationCents(asset, entry);
      if (deviation === null) continue;
      proposals.push({ assetId: asset.id, entryId: entry.id, deviation, days: Math.abs(diff), diff });
    }
  }
  proposals.sort((a, b) => a.deviation - b.deviation || a.days - b.days);
  const usedAssets = new Set();
  const usedEntries = new Set();
  const result = [];
  for (const proposal of proposals) {
    if (usedAssets.has(proposal.assetId) || usedEntries.has(proposal.entryId)) continue;
    usedAssets.add(proposal.assetId);
    usedEntries.add(proposal.entryId);
    const when = proposal.diff === 0 ? 'am Anschaffungstag' : `${proposal.days} Tage ${proposal.diff < 0 ? 'vor' : 'nach'} der Anschaffung`;
    result.push({ assetId: proposal.assetId, entryId: proposal.entryId,
      reason: `Betrag passt zu den Anschaffungskosten, gebucht ${when}${options.smallBusiness ? ' (Kleinunternehmer: brutto)' : ''}` });
  }
  return result;
}

/**
 * Betrag, der bei einer verknüpften Kaufbuchung aus den Betriebsausgaben herausfällt, weil die Anschaffungskosten
 * über die AfA laufen. Kleinunternehmer, nicht abziehbare Vorsteuer oder unvollständige USt-Angaben: voller Bruttobetrag.
 * Sonst der Nettobetrag; die abziehbare Vorsteuer bleibt Betriebsausgabe.
 */
export function assetPurchaseExclusion(entry, options = {}) {
  const gross = Math.round((Number(entry?.amount) || 0) * 100) / 100;
  if (options.smallBusiness || entry?.inputTaxDeductible !== true) return gross;
  if (entry.vatTreatment !== 'taxable' || entry.netAmount == null || entry.vatAmount == null) return gross;
  const net = Number(entry.netAmount);
  const vat = Number(entry.vatAmount);
  if (!Number.isFinite(net) || !Number.isFinite(vat) || net < 0 || vat < 0
    || Math.abs(toCents(net) + toCents(vat) - toCents(gross)) > 1) return gross;
  return Math.round(net * 100) / 100;
}
