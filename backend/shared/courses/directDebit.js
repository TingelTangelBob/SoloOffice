import { ibanFormatError, bicFormatError, normalizeIdentifier } from '../companyValidation.js';
import { bankDayAfter, isBankDay, isDay } from './schedule.js';

/**
 * SEPA-Basislastschrift (CORE) als `pain.008.001.08`.
 * Seit 2016 gibt es keine Pflicht mehr, den ersten Einzug als FRST zu kennzeichnen;
 * alle Einzüge laufen deshalb als RCUR.
 */
export const DIRECT_DEBIT_NAMESPACE = 'urn:iso:std:iso:20022:tech:xsd:pain.008.001.08';
// EWR-Länder im SEPA-Raum. Außerhalb verlangt das Format zusätzlich Anschrift und BIC des Zahlers.
const EEA = new Set(['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IS', 'IT', 'LI', 'LT', 'LU', 'LV', 'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK']);

function mod97(text) {
  let rest = 0;
  for (const character of text) {
    const digits = /[A-Z]/.test(character) ? String(character.charCodeAt(0) - 55) : character;
    for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest;
}

/** Gläubiger-ID: Stellen 5–7 (Geschäftsbereich) zählen nicht zur Prüfziffer. */
export function creditorIdError(value) {
  const id = normalizeIdentifier(value);
  if (!id) return 'Bitte die Gläubiger-ID eingeben. Sie bekommen sie kostenlos bei der Deutschen Bundesbank.';
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{3}[A-Z0-9]{1,28}$/.test(id) || (id.startsWith('DE') && id.length !== 18)) return 'Die Gläubiger-ID hat ein ungültiges Format. Eine deutsche hat 18 Zeichen, z. B. DE98ZZZ09999999999.';
  return mod97(id.slice(7) + id.slice(0, 4)) === 1 ? null : 'Die Prüfziffer der Gläubiger-ID stimmt nicht.';
}

const REFERENCE = /^[A-Za-z0-9+?/:().,' -]{1,35}$/;
export function validateMandate(input, today) {
  const iban = normalizeIdentifier(input?.iban);
  const accountHolder = String(input?.accountHolder ?? '').trim();
  const reference = String(input?.reference ?? '').trim();
  const signedOn = input?.signedOn;
  const ibanError = !iban ? 'Bitte die IBAN eingeben.' : ibanFormatError(iban);
  if (ibanError) return { error: ibanError };
  if (!EEA.has(iban.slice(0, 2))) return { error: 'Lastschriften sind nur von Konten im Europäischen Wirtschaftsraum möglich.' };
  if (!accountHolder || accountHolder.length > 70) return { error: 'Bitte den Kontoinhaber mit höchstens 70 Zeichen eingeben.' };
  if (!REFERENCE.test(reference) || reference.startsWith('/') || reference.endsWith('/') || reference.includes('//')) return { error: 'Die Mandatsreferenz darf höchstens 35 Zeichen haben, ohne Umlaute.' };
  if (!isDay(signedOn) || signedOn > today) return { error: 'Bitte das Datum der Unterschrift angeben. Es darf nicht in der Zukunft liegen.' };
  return { data: { iban, accountHolder, reference, signedOn } };
}

export function nextMandateReference(references, year) {
  const pattern = new RegExp(`^M-${year}-(\\d+)$`);
  const highest = references.reduce((max, value) => Math.max(max, Number(value.match(pattern)?.[1] || 0)), 0);
  return `M-${year}-${String(highest + 1).padStart(4, '0')}`;
}

/** Ein Mandat erlischt, wenn es 36 Monate lang nicht genutzt wurde. */
export function mandateExpiresOn(mandate) {
  const base = mandate.lastCollectedOn && mandate.lastCollectedOn > mandate.signedOn ? mandate.lastCollectedOn : mandate.signedOn;
  return `${Number(base.slice(0, 4)) + 3}${base.slice(4)}`;
}
export function mandateProblem(mandate, collectionDate) {
  if (!mandate) return 'Kein Mandat';
  if (mandate.status !== 'active') return 'Mandat widerrufen';
  if (mandateExpiresOn(mandate) < collectionDate) return 'Mandat abgelaufen (36 Monate nicht genutzt)';
  return null;
}

export function collectionDateError(day, today) {
  if (!isDay(day)) return 'Bitte einen gültigen Einzugstermin angeben.';
  if (!isBankDay(day)) return 'Der Einzugstermin muss ein Bankarbeitstag sein.';
  if (day < bankDayAfter(today, 1)) return 'Der Einzugstermin muss mindestens einen Bankarbeitstag in der Zukunft liegen.';
  if (day > `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`) return 'Der Einzugstermin liegt zu weit in der Zukunft.';
  return null;
}

/** SEPA-Zeichensatz: Umlaute umschreiben, alles andere Unzulässige ersetzen. */
export function sepaText(value, max) {
  const map = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss', '&': '+', '–': '-', '—': '-', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', æ: 'ae', Æ: 'Ae' };
  return String(value ?? '').normalize('NFC').replace(/[äöüÄÖÜß&–—øØłŁæÆ]/g, character => map[character])
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9+?/:().,' -]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max).trim();
}
const escapeXml = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;');
const amount = cents => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

export function creditorProblem(creditor) {
  if (!sepaText(creditor.name, 70)) return 'Bitte den Firmennamen in den Firmendaten ergänzen.';
  const iban = normalizeIdentifier(creditor.iban);
  if (!iban || ibanFormatError(iban)) return 'Bitte eine gültige IBAN in den Firmendaten hinterlegen.';
  if (creditor.bic && bicFormatError(creditor.bic)) return 'Die BIC in den Firmendaten ist ungültig.';
  return creditorIdError(creditor.creditorId);
}

export function buildDirectDebitXml(batch) {
  const problem = creditorProblem(batch.creditor);
  if (problem) throw new Error(problem);
  if (!batch.items.length) throw new Error('Die Lastschriftdatei enthält keine Einzüge.');
  const text = (value, max) => escapeXml(sepaText(value, max));
  const count = batch.items.length;
  const sum = amount(batch.items.reduce((total, item) => total + item.amountCents, 0));
  const agent = bic => bic ? `<BICFI>${normalizeIdentifier(bic)}</BICFI>` : '<Othr><Id>NOTPROVIDED</Id></Othr>';
  const name = text(batch.creditor.name, 70);
  const items = batch.items.map(item => `      <DrctDbtTxInf>
        <PmtId><EndToEndId>${text(item.endToEndId, 35)}</EndToEndId></PmtId>
        <InstdAmt Ccy="EUR">${amount(item.amountCents)}</InstdAmt>
        <DrctDbtTx><MndtRltdInf><MndtId>${text(item.mandateReference, 35)}</MndtId><DtOfSgntr>${item.mandateSignedOn}</DtOfSgntr></MndtRltdInf></DrctDbtTx>
        <DbtrAgt><FinInstnId>${agent(null)}</FinInstnId></DbtrAgt>
        <Dbtr><Nm>${text(item.accountHolder, 70)}</Nm></Dbtr>
        <DbtrAcct><Id><IBAN>${normalizeIdentifier(item.iban)}</IBAN></Id></DbtrAcct>
        <RmtInf><Ustrd>${text(`Rechnung ${item.invoiceNumber}`, 140)}</Ustrd></RmtInf>
      </DrctDbtTxInf>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="${DIRECT_DEBIT_NAMESPACE}">
  <CstmrDrctDbtInitn>
    <GrpHdr>
      <MsgId>${text(batch.messageId, 35)}</MsgId>
      <CreDtTm>${new Date(batch.createdAt).toISOString().slice(0, 19)}</CreDtTm>
      <NbOfTxs>${count}</NbOfTxs>
      <CtrlSum>${sum}</CtrlSum>
      <InitgPty><Nm>${name}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${text(batch.messageId, 35)}</PmtInfId>
      <PmtMtd>DD</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>${count}</NbOfTxs>
      <CtrlSum>${sum}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl><LclInstrm><Cd>CORE</Cd></LclInstrm><SeqTp>RCUR</SeqTp></PmtTpInf>
      <ReqdColltnDt>${batch.collectionDate}</ReqdColltnDt>
      <Cdtr><Nm>${name}</Nm></Cdtr>
      <CdtrAcct><Id><IBAN>${normalizeIdentifier(batch.creditor.iban)}</IBAN></Id></CdtrAcct>
      <CdtrAgt><FinInstnId>${agent(batch.creditor.bic)}</FinInstnId></CdtrAgt>
      <ChrgBr>SLEV</ChrgBr>
      <CdtrSchmeId><Id><PrvtId><Othr><Id>${normalizeIdentifier(batch.creditor.creditorId)}</Id><SchmeNm><Prtry>SEPA</Prtry></SchmeNm></Othr></PrvtId></Id></CdtrSchmeId>
${items}
    </PmtInf>
  </CstmrDrctDbtInitn>
</Document>
`;
}
