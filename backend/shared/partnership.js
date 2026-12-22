/**
 * Gesellschafter einer GbR oder anderen Personengesellschaft (SO-107).
 *
 * Steuerlich ist die Gesellschaft selbst Unternehmerin (Umsatzsteuer) und bei
 * gewerblicher Tätigkeit Schuldnerin der Gewerbesteuer. Der Gewinn wird nach
 * dem vereinbarten Schlüssel auf die Gesellschafter verteilt und dort mit der
 * Einkommensteuer erfasst (§ 15 Abs. 1 Nr. 2, § 18 Abs. 4 EStG). Grundlage ist
 * die gesonderte und einheitliche Feststellung (§ 180 Abs. 1 Nr. 2 Buchst. a AO).
 */

export const PARTNERSHIP_LEGAL_FORMS = Object.freeze(['gbr', 'partnership']);
export const MAX_PARTNERS = 20;
const NAME_MAX = 120;
const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

export function isPartnershipLegalForm(legalForm) {
  return PARTNERSHIP_LEGAL_FORMS.includes(String(legalForm || '').toLowerCase());
}

/** Liest gespeicherte oder eingegebene Gesellschafter tolerant ein. */
export function normalizePartners(value) {
  let list = value;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { list = []; }
  }
  if (!Array.isArray(list)) return [];
  return list.filter(item => item && typeof item === 'object').map((item, index) => ({
    id: typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : `partner-${index + 1}`,
    name: typeof item.name === 'string' ? item.name.trim() : '',
    sharePercent: Number.isFinite(Number(item.sharePercent)) && item.sharePercent !== '' && item.sharePercent != null
      ? Number(item.sharePercent) : null,
    isSelf: item.isSelf === true,
  }));
}

/** Prüft das Format beim Speichern; unvollständige Verteilungen bleiben speicherbar. */
export function partnersValidationError(value) {
  if (value == null) return null;
  if (!Array.isArray(value)) return 'Gesellschafter müssen als Liste übergeben werden.';
  if (value.length > MAX_PARTNERS) return `Es sind höchstens ${MAX_PARTNERS} Gesellschafter möglich.`;
  let self = 0;
  for (const [index, item] of value.entries()) {
    const label = `Gesellschafter ${index + 1}`;
    if (!item || typeof item !== 'object') return `${label}: ungültige Angabe.`;
    if (typeof item.name !== 'string' || !item.name.trim()) return `${label}: Bitte einen Namen eingeben.`;
    if (item.name.trim().length > NAME_MAX) return `${label}: Der Name darf höchstens ${NAME_MAX} Zeichen lang sein.`;
    if (item.sharePercent != null && item.sharePercent !== '') {
      const share = Number(item.sharePercent);
      if (!Number.isFinite(share) || share <= 0 || share > 100) return `${label}: Der Gewinnanteil muss größer als 0 und höchstens 100 % sein.`;
      if (Math.abs(round2(share) - share) > 1e-9) return `${label}: Der Gewinnanteil darf höchstens zwei Nachkommastellen haben.`;
    }
    if (item.isSelf != null && typeof item.isSelf !== 'boolean') return `${label}: ungültige Angabe zu „Das bin ich“.`;
    if (item.isSelf === true) self += 1;
  }
  if (self > 1) return 'Nur ein Gesellschafter kann als „Das bin ich“ markiert sein.';
  return null;
}

/** Was für eine Gewinnverteilung noch fehlt; leer bedeutet vollständig. */
export function partnershipProblems(value) {
  const partners = normalizePartners(value);
  const problems = [];
  if (partners.length < 2) problems.push('Mindestens zwei Gesellschafter eintragen.');
  if (partners.some(item => !item.name)) problems.push('Jeden Gesellschafter mit Namen eintragen.');
  if (partners.some(item => !(item.sharePercent > 0))) problems.push('Für jeden Gesellschafter einen Gewinnanteil eintragen.');
  const sum = round2(partners.reduce((total, item) => total + (item.sharePercent > 0 ? item.sharePercent : 0), 0));
  if (partners.length >= 2 && partners.every(item => item.sharePercent > 0) && Math.abs(sum - 100) > 0.001) {
    problems.push(`Die Gewinnanteile ergeben ${String(sum).replace('.', ',')} % statt 100 %.`);
  }
  if (partners.filter(item => item.isSelf).length !== 1) problems.push('Markieren, welcher Gesellschafter Sie selbst sind.');
  return problems;
}

/** Verteilt einen Betrag nach Anteilen; der Rundungsrest geht an den letzten Gesellschafter. */
export function splitByShares(amount, value) {
  const partners = normalizePartners(value);
  const total = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  let assigned = 0;
  return partners.map((partner, index) => {
    const part = index === partners.length - 1 ? round2(total - assigned) : round2(total * (partner.sharePercent || 0) / 100);
    assigned = round2(assigned + part);
    return { ...partner, amount: part };
  });
}

/**
 * Frist der Feststellungserklärung ohne Steuerberatung: 31. Juli des Folgejahres
 * (§ 149 Abs. 2 AO), an Wochenenden der nächste Werktag (§ 108 Abs. 3 AO).
 */
export function partnershipFilingDeadline(year) {
  const date = new Date(Date.UTC(Number(year) + 1, 6, 31));
  while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
