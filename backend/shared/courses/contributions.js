import { monthRange } from './schedule.js';

export const VAT_MODES = Object.freeze({
  exempt: { label: 'Steuerfrei (§ 4 UStG)', taxRate: 0, vatTreatment: 'exempt' },
  small_business: { label: 'Kleinunternehmer (§ 19 UStG)', taxRate: 0, vatTreatment: null },
  standard: { label: '19 % Umsatzsteuer', taxRate: 19, vatTreatment: null },
  reduced: { label: '7 % Umsatzsteuer', taxRate: 7, vatTreatment: null },
});

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
export const periodLabel = period => period === 'once' ? 'Kursbeitrag' : `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

/**
 * Welche Beiträge gehören in den Monat? Bereits berechnete Zeilen kommen mit
 * `charge` zurück, damit die Vorschau sie zeigt, aber nicht noch einmal abrechnet.
 * Beträge sind Endpreise in Cent.
 */
export function planContributions({ groups, participants, enrollments, charges }, period) {
  const range = monthRange(period);
  if (!range) return [];
  const groupById = new Map(groups.map(item => [item.id, item]));
  const participantById = new Map(participants.map(item => [item.id, item]));
  const chargeByKey = new Map(charges.map(item => [`${item.enrollmentId}:${item.period}`, item]));
  const lines = [];
  for (const enrollment of enrollments) {
    const group = groupById.get(enrollment.groupId);
    const participant = participantById.get(enrollment.participantId);
    if (!group || !participant || enrollment.status !== 'active') continue;
    const once = group.billingMode === 'once';
    const key = once ? 'once' : period;
    const charge = chargeByKey.get(`${enrollment.id}:${key}`) || null;
    const starts = enrollment.startsOn > group.startsOn ? enrollment.startsOn : group.startsOn;
    const ends = [enrollment.endsOn, group.endsOn].filter(Boolean).sort()[0] || null;
    if (starts > range.to || (ends && ends < range.from)) continue;
    // Einmalbeiträge erscheinen nur im Monat ihrer Berechnung oder solange sie offen sind.
    if (once && charge && charge.billedPeriod !== period) continue;
    const amountCents = enrollment.feeCents ?? group.feeCents;
    if (!charge && !(amountCents > 0)) continue;
    lines.push({
      enrollmentId: enrollment.id, period: key, groupId: group.id, groupName: group.name,
      participantId: participant.id, participantName: participant.name, customerId: participant.customerId,
      vatMode: group.vatMode, amountCents: charge ? charge.amountCents : amountCents, charge,
    });
  }
  return lines.sort((a, b) => a.participantName.localeCompare(b.participantName, 'de') || a.groupName.localeCompare(b.groupName, 'de'));
}

/**
 * Teilt vereinbarte Endpreise in Nettopreise auf. Die Nettosumme passt zur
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

/** Eine Rechnung je Zahler und Steuerbehandlung. */
export function contributionInvoices(lines, period) {
  const drafts = new Map();
  for (const line of lines) {
    const key = `${line.customerId}:${line.vatMode}`;
    if (!drafts.has(key)) drafts.set(key, { customerId: line.customerId, vatMode: line.vatMode, lines: [] });
    drafts.get(key).lines.push(line);
  }
  return [...drafts.values()].map(draft => {
    const mode = VAT_MODES[draft.vatMode];
    const net = netPrices(draft.lines.map(line => line.amountCents), mode.taxRate);
    const totalCents = draft.lines.reduce((sum, line) => sum + line.amountCents, 0);
    return {
      ...draft, totalCents, vatTreatment: mode.vatTreatment,
      items: draft.lines.map((line, index) => ({
        description: `${line.groupName}, ${periodLabel(line.period === 'once' ? 'once' : period)} – ${line.participantName}`,
        quantity: 1, unitPrice: net[index] / 100, taxRate: mode.taxRate, order: index + 1,
      })),
    };
  });
}

/** Prüft die Auswahl aus der Oberfläche gegen den aktuellen Plan. */
export function selectContributions(plan, selection) {
  if (!Array.isArray(selection) || !selection.length) return { error: 'Bitte mindestens einen Beitrag auswählen.' };
  if (selection.length > 500) return { error: 'Bitte höchstens 500 Beiträge auf einmal abrechnen.' };
  const byId = new Map(plan.map(line => [line.enrollmentId, line]));
  const seen = new Set();
  const lines = [];
  for (const item of selection) {
    const line = byId.get(item?.enrollmentId);
    if (!line || seen.has(line.enrollmentId)) return { error: 'Die Auswahl passt nicht mehr zu den Anmeldungen. Bitte die Vorschau neu laden.' };
    seen.add(line.enrollmentId);
    if (line.charge) continue;
    const amountCents = item.amountCents ?? line.amountCents;
    if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > 9_999_999) return { error: `Der Beitrag für ${line.participantName} ist ungültig.` };
    lines.push({ ...line, amountCents });
  }
  return lines.length ? { lines } : { error: 'Diese Beiträge sind bereits abgerechnet.' };
}

const dateLabel = day => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
export function collectionNotice({ collectionDate, mandateReference, creditorId }) {
  return `Den Betrag ziehen wir am ${dateLabel(collectionDate)} per SEPA-Lastschrift ein. Bitte nicht überweisen. Mandatsreferenz: ${mandateReference}, Gläubiger-ID: ${creditorId}.`;
}
