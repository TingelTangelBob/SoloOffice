/**
 * Steuerliche Behandlung von Ausgangsrechnungen ohne deutsche Umsatzsteuer (SO-104).
 *
 * Eine Rechnung, deren Positionen alle 0 % tragen, kann bei regelbesteuerten Unternehmern
 * Verschiedenes bedeuten: Reverse Charge im Inland (§ 13b UStG), sonstige Leistung an ein
 * Unternehmen im übrigen EU-Gebiet (§ 3a Abs. 2, § 18b UStG), innergemeinschaftliche Lieferung
 * (§ 4 Nr. 1 Buchst. b, § 6a UStG), nicht steuerbare Leistung an einen Kunden außerhalb der EU,
 * Ausfuhrlieferung (§ 4 Nr. 1 Buchst. a, § 6 UStG), steuerfreie Leistung ohne Vorsteuerabzug
 * (§ 4 Nr. 8 bis 29 UStG) oder Nullsteuersatz (§ 12 Abs. 3 UStG). Davon hängen Rechnungshinweis,
 * XML-Steuerkategorie, UStVA-Kennzahl und Zusammenfassende Meldung ab.
 *
 * Quellen: § 14a Abs. 1, 3 und 5 UStG; § 18a UStG; § 18b Satz 1 Nr. 2 UStG;
 * Vordruckmuster UStVA 2026; EN 16931 (Kategorien AE, E, G, K, O, Z).
 */

/** Mitgliedstaaten der EU (ISO 3166-1). Griechenland trägt in USt-IdNr. und ZM das Präfix „EL“. */
export const EU_COUNTRY_CODES = Object.freeze(['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK']);
const EU = new Set(EU_COUNTRY_CODES);

export const INVOICE_VAT_TREATMENTS = Object.freeze(['domestic_reverse_charge', 'eu_service', 'eu_goods', 'third_country', 'export_goods', 'exempt', 'zero_rate']);

const fold = value => String(value ?? '').trim().toLocaleLowerCase('de-DE')
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z]/g, '');

// Häufige Schreibweisen, die Intl.DisplayNames nicht liefert.
const ALIASES = {
  deutschland: 'DE', germany: 'DE', brd: 'DE', bundesrepublikdeutschland: 'DE',
  oesterreich: 'AT', osterreich: 'AT', austria: 'AT', holland: 'NL', niederlande: 'NL', netherlands: 'NL', thenetherlands: 'NL',
  schweiz: 'CH', switzerland: 'CH', suisse: 'CH', svizzera: 'CH', liechtenstein: 'LI',
  grossbritannien: 'GB', vereinigteskoenigreich: 'GB', unitedkingdom: 'GB', uk: 'GB', england: 'GB', schottland: 'GB', wales: 'GB',
  usa: 'US', vereinigtestaaten: 'US', unitedstates: 'US', unitedstatesofamerica: 'US', tschechien: 'CZ', tschechischerepublik: 'CZ', czechia: 'CZ', czechrepublic: 'CZ',
  el: 'GR', griechenland: 'GR', greece: 'GR',
};

let namesByFold = null;
function countryNames() {
  if (namesByFold) return namesByFold;
  namesByFold = new Map();
  try {
    const codes = [];
    for (let a = 65; a <= 90; a += 1) for (let b = 65; b <= 90; b += 1) codes.push(String.fromCharCode(a, b));
    for (const language of ['de', 'en']) {
      const names = new Intl.DisplayNames([language], { type: 'region', fallback: 'none' });
      for (const code of codes) {
        let name;
        try { name = names.of(code); } catch { name = undefined; }
        if (name) { const key = fold(name); if (key && !namesByFold.has(key)) namesByFold.set(key, code); }
      }
    }
  } catch { /* Ohne Intl.DisplayNames bleiben nur Codes und Aliase. */ }
  return namesByFold;
}

/** Ländercode (ISO 3166-1 Alpha-2) aus Freitext wie „Österreich“, „AT“ oder „Netherlands“; sonst null. */
export function countryCodeOf(country) {
  const raw = String(country ?? '').trim();
  if (!raw) return null;
  if (/^[A-Za-z]{2}$/.test(raw)) { const code = raw.toUpperCase(); return code === 'EL' ? 'GR' : code === 'UK' ? 'GB' : code; }
  const key = fold(raw);
  return ALIASES[key] ?? countryNames().get(key) ?? null;
}

export const isEuCountry = code => EU.has(String(code || '').toUpperCase());

/**
 * Zerlegt eine USt-IdNr. in Länderpräfix und Nummer („ATU12345678“ → AT, U12345678).
 * Leer- und Trennzeichen werden entfernt. Ohne gültiges Präfix: null.
 */
export function splitVatId(vatId) {
  const compact = String(vatId ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const match = /^([A-Z]{2})([A-Z0-9]{2,12})$/.exec(compact);
  if (!match) return null;
  const prefix = match[1];
  const country = prefix === 'EL' ? 'GR' : prefix === 'XI' ? 'XI' : prefix;
  if (!EU.has(country) && prefix !== 'XI') return null;
  return { prefix, country, number: match[2], formatted: `${prefix}${match[2]}` };
}

const TREATMENT_INFO = Object.freeze({
  domestic_reverse_charge: Object.freeze({
    label: 'Inland: Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)',
    clause: 'Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG).',
    xmlCategory: 'AE', exemptionReason: 'Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)',
    kennzahl: 'kz60', zmType: null, needsBuyerVatId: false, sellerVatId: true,
  }),
  eu_service: Object.freeze({
    label: 'EU-Unternehmen: sonstige Leistung, Reverse Charge',
    clause: 'Steuerschuldnerschaft des Leistungsempfängers / Reverse charge (Art. 196 MwStSystRL).',
    xmlCategory: 'AE', exemptionReason: 'Steuerschuldnerschaft des Leistungsempfängers / Reverse charge',
    kennzahl: 'kz21', zmType: 'S', needsBuyerVatId: true, sellerVatId: true,
  }),
  eu_goods: Object.freeze({
    label: 'EU-Unternehmen: innergemeinschaftliche Lieferung',
    clause: 'Steuerfreie innergemeinschaftliche Lieferung (§ 4 Nr. 1 Buchst. b, § 6a UStG) / Intra-Community supply exempt (Art. 138 MwStSystRL).',
    xmlCategory: 'K', exemptionReason: 'Steuerfreie innergemeinschaftliche Lieferung',
    kennzahl: 'kz41', zmType: 'L', needsBuyerVatId: true, sellerVatId: true,
  }),
  third_country: Object.freeze({
    label: 'Kunde außerhalb der EU: Leistung, im Inland nicht steuerbar',
    clause: 'Im Inland nicht steuerbare Leistung (Leistungsort im Ausland) / Not subject to German VAT.',
    xmlCategory: 'O', exemptionReason: 'Im Inland nicht steuerbar (Leistungsort im Ausland)',
    kennzahl: 'kz45', zmType: null, needsBuyerVatId: false, sellerVatId: false,
  }),
  export_goods: Object.freeze({
    label: 'Kunde außerhalb der EU: Warenlieferung (Ausfuhr)',
    clause: 'Steuerfreie Ausfuhrlieferung (§ 4 Nr. 1 Buchst. a, § 6 UStG) / VAT-exempt export.',
    xmlCategory: 'G', exemptionReason: 'Steuerfreie Ausfuhrlieferung (§ 4 Nr. 1 Buchst. a, § 6 UStG)',
    kennzahl: 'kz43', zmType: null, needsBuyerVatId: false, sellerVatId: true, taxedOnReceipt: true,
  }),
  exempt: Object.freeze({
    label: 'Steuerfreie Leistung (§ 4 UStG), z. B. Unterricht, Heilbehandlung, Vermietung',
    clause: 'Steuerfreie Leistung nach § 4 UStG.',
    xmlCategory: 'E', exemptionReason: 'Steuerfreie Leistung nach § 4 UStG',
    kennzahl: 'kz48', zmType: null, needsBuyerVatId: false, sellerVatId: true, taxedOnReceipt: true,
  }),
  zero_rate: Object.freeze({
    label: 'Nullsteuersatz für Photovoltaikanlagen (§ 12 Abs. 3 UStG)',
    clause: 'Umsatzsteuersatz 0 % nach § 12 Abs. 3 UStG (Photovoltaikanlage).',
    xmlCategory: 'Z', exemptionReason: '',
    kennzahl: 'kz87', zmType: null, needsBuyerVatId: false, sellerVatId: true, taxedOnReceipt: true,
  }),
});

export function invoiceVatTreatmentInfo(treatment) {
  return TREATMENT_INFO[treatment] || null;
}

const allZero = items => Array.isArray(items) && items.length > 0 && items.every(item => Number(item?.taxRate) === 0);

/**
 * Vorschlag aus dem Kundenland: Deutschland oder unbekannt → § 13b (bisheriges Verhalten),
 * anderer EU-Staat → sonstige Leistung an ein EU-Unternehmen, sonst → Drittland.
 */
export function suggestInvoiceVatTreatment(customer = {}) {
  const code = countryCodeOf(customer?.country);
  if (!code || code === 'DE') return 'domestic_reverse_charge';
  if (isEuCountry(code)) return 'eu_service';
  return 'third_country';
}

/**
 * Maßgebliche Behandlung einer Rechnung. Nur bei Regelbesteuerung und ausschließlich 0-%-Positionen;
 * sonst null. Eine gespeicherte Wahl hat Vorrang vor dem Vorschlag.
 */
export function resolveInvoiceVatTreatment({ items, vatTreatment, customer, isSmallBusiness } = {}) {
  if (isSmallBusiness || !allZero(items)) return null;
  if (INVOICE_VAT_TREATMENTS.includes(vatTreatment)) return vatTreatment;
  return suggestInvoiceVatTreatment(customer);
}

/** Prüft Pflichtangaben einer Behandlung; liefert deutsche Hinweise (leer = in Ordnung). */
export function invoiceVatTreatmentProblems(treatment, { customer, company } = {}) {
  const info = invoiceVatTreatmentInfo(treatment);
  if (!info) return [];
  const problems = [];
  const code = countryCodeOf(customer?.country);
  if (treatment === 'eu_service' || treatment === 'eu_goods') {
    if (!code || !isEuCountry(code) || code === 'DE') problems.push('Der Kunde hat keine Anschrift in einem anderen EU-Staat.');
    const vat = splitVatId(customer?.taxId);
    if (!vat) problems.push('Für Reverse Charge und Zusammenfassende Meldung braucht der Kunde eine gültige USt-IdNr. aus seinem EU-Staat.');
    else if (code && vat.country !== code && vat.prefix !== 'XI') problems.push(`Die USt-IdNr. des Kunden (${vat.prefix}) passt nicht zum Land der Anschrift.`);
    if (!splitVatId(company?.taxId)) problems.push('Auf der Rechnung muss deine eigene USt-IdNr. stehen. Bitte in den Firmendaten eintragen.');
  }
  if (treatment === 'domestic_reverse_charge' && !splitVatId(customer?.taxId)) problems.push('Für eine E-Rechnung mit Reverse Charge braucht der Kunde eine USt-IdNr. Ohne sie bitte als PDF versenden.');
  if (treatment === 'domestic_reverse_charge' && code && code !== 'DE') problems.push('Der Kunde sitzt im Ausland. § 13b UStG im Inland passt nur, wenn die Leistung in Deutschland steuerbar ist, zum Beispiel bei Arbeiten an einem Grundstück in Deutschland.');
  if (treatment === 'export_goods' && !splitVatId(company?.taxId)) problems.push('Eine E-Rechnung über eine Ausfuhr braucht deine eigene USt-IdNr. Bitte in den Firmendaten eintragen.');
  if (['third_country', 'export_goods'].includes(treatment) && code && (code === 'DE' || isEuCountry(code))) problems.push('Der Kunde sitzt nicht außerhalb der EU.');
  return problems;
}
