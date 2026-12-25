import type jsPDF from 'jspdf';
import type { CourseGroup, CourseParticipant, CourseSession } from '../../../backend/shared/courses/index.js';

async function newPdf(orientation: 'portrait' | 'landscape') {
  const [{ default: Pdf }, { embedDocumentFonts }] = await Promise.all([import('jspdf'), import('../../utils/pdf/documentFonts')]);
  const pdf: jsPDF = new Pdf({ orientation, putOnlyUsedFonts: true, compress: true });
  await embedDocumentFonts(pdf);
  return pdf;
}
const fit = (pdf: jsPDF, text: string, width: number) => {
  if (pdf.getTextWidth(text) <= width) return text;
  let value = text;
  while (value && pdf.getTextWidth(`${value}…`) > width) value = value.slice(0, -1);
  return `${value}…`;
};

/** Liste zum Ausdrucken: Namen links, eine Spalte je Termin. */
export async function downloadAttendancePdf({ group, schedule, monthLabel, participants, sessions, dayLabel }: {
  group: CourseGroup; schedule: string; monthLabel: string; participants: CourseParticipant[]; sessions: CourseSession[]; dayLabel: (day: string) => string;
}) {
  const pdf = await newPdf('landscape');
  const width = pdf.internal.pageSize.getWidth();
  const height = pdf.internal.pageSize.getHeight();
  const left = 14;
  const nameWidth = 70;
  const row = 9;
  const columns = sessions.filter(session => session.status === 'planned').slice(0, 12);
  const cell = columns.length ? Math.min(24, (width - left * 2 - nameWidth) / columns.length) : 0;
  const right = left + nameWidth + cell * columns.length;
  let y = 0;
  const head = () => {
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(16); pdf.setTextColor(25, 25, 30);
    pdf.text(fit(pdf, group.name, width - left * 2), left, 18);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10); pdf.setTextColor(90, 90, 100);
    pdf.text(fit(pdf, [monthLabel, schedule, group.location].filter(Boolean).join(' · '), width - left * 2), left, 25);
    y = 36;
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9); pdf.setTextColor(25, 25, 30);
    pdf.text('Name', left, y);
    columns.forEach((session, index) => pdf.text(fit(pdf, dayLabel(session.date), cell - 2), left + nameWidth + cell * index + cell / 2, y, { align: 'center' }));
    y += 3;
    pdf.setDrawColor(120, 120, 130); pdf.line(left, y, right, y);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10);
  };
  const marks = { present: 'x', absent: '–', excused: 'e' };
  head();
  for (const participant of participants) {
    if (y + row > height - 16) { pdf.addPage(); head(); }
    pdf.text(fit(pdf, participant.name, nameWidth - 4), left, y + 6);
    pdf.setDrawColor(200, 200, 208);
    columns.forEach((session, index) => {
      const x = left + nameWidth + cell * index;
      pdf.rect(x, y, cell, row);
      const state = session.attendance.find(item => item.participantId === participant.id)?.state;
      if (state) pdf.text(marks[state], x + cell / 2, y + 6, { align: 'center' });
    });
    y += row;
    pdf.line(left, y, left + nameWidth, y);
  }
  pdf.setFontSize(8); pdf.setTextColor(110, 110, 120);
  pdf.text('x = da, – = fehlt, e = entschuldigt', left, Math.min(y + 8, height - 8));
  pdf.save(`anwesenheit-${group.name.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-').replace(/^-|-$/g, '')}.pdf`);
}

/** Vordruck für das SEPA-Basislastschriftmandat zum Ausfüllen und Unterschreiben. */
export async function downloadMandateForm({ creditorName, creditorAddress, creditorId, reference, payer }: {
  creditorName: string; creditorAddress: string; creditorId: string; reference: string; payer: string;
}) {
  const pdf = await newPdf('portrait');
  const left = 20;
  const width = pdf.internal.pageSize.getWidth() - left * 2;
  let y = 24;
  const paragraph = (text: string, size = 11, weight: 'normal' | 'bold' = 'normal') => {
    pdf.setFont('helvetica', weight); pdf.setFontSize(size);
    const lines = pdf.splitTextToSize(text, width) as string[];
    pdf.text(lines, left, y);
    y += lines.length * size * 0.45 + 4;
  };
  const line = (label: string, value = '') => {
    y += 8;
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11);
    if (value) pdf.text(fit(pdf, value, width), left, y - 1.5);
    pdf.setDrawColor(120, 120, 130); pdf.line(left, y, left + width, y);
    pdf.setFontSize(8); pdf.setTextColor(100, 100, 110); pdf.text(label, left, y + 4); pdf.setTextColor(25, 25, 30);
    y += 8;
  };
  pdf.setTextColor(25, 25, 30);
  paragraph('SEPA-Lastschriftmandat', 18, 'bold');
  y += 2;
  paragraph(creditorName, 11, 'bold');
  if (creditorAddress) paragraph(creditorAddress);
  paragraph(`Gläubiger-Identifikationsnummer: ${creditorId}`);
  paragraph(`Mandatsreferenz: ${reference}`);
  y += 4;
  paragraph(`Ich ermächtige ${creditorName}, Zahlungen von meinem Konto mittels Lastschrift einzuziehen. Zugleich weise ich mein Kreditinstitut an, die von ${creditorName} auf mein Konto gezogenen Lastschriften einzulösen.`);
  paragraph('Hinweis: Ich kann innerhalb von acht Wochen, beginnend mit dem Belastungsdatum, die Erstattung des belasteten Betrages verlangen. Es gelten dabei die mit meinem Kreditinstitut vereinbarten Bedingungen.');
  paragraph('Zahlungsart: Wiederkehrende Zahlung');
  line('Vor- und Nachname (Kontoinhaber)', payer);
  line('Straße und Hausnummer');
  line('Postleitzahl und Ort');
  line('IBAN');
  line('Ort, Datum');
  y += 8;
  line('Unterschrift des Kontoinhabers');
  pdf.save(`sepa-mandat-${reference}.pdf`);
}
