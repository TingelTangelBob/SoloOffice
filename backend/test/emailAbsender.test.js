import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { absenderAusUmgebung } from '../services/emailService.js';

test('Absender: reine Adresse bleibt, Name aus EMAIL_FROM_NAME oder Standard', () => {
  assert.deepEqual(absenderAusUmgebung({ EMAIL_FROM: 'info@example.test', EMAIL_FROM_NAME: 'SoloOffice' }), { email: 'info@example.test', name: 'SoloOffice' });
  assert.deepEqual(absenderAusUmgebung({ EMAIL_FROM: 'info@example.test' }, 'Rechnungsversand'), { email: 'info@example.test', name: 'Rechnungsversand' });
});

test('Absender: „Name <adresse>“ aus der Control Plane wird zerlegt', () => {
  assert.deepEqual(absenderAusUmgebung({ EMAIL_FROM: 'SoloOffice <info@example.test>' }), { email: 'info@example.test', name: 'SoloOffice' });
  assert.deepEqual(absenderAusUmgebung({ EMAIL_FROM: '"Solo Office" <info@example.test>' }), { email: 'info@example.test', name: 'Solo Office' });
  // EMAIL_FROM_NAME hat Vorrang.
  assert.deepEqual(absenderAusUmgebung({ EMAIL_FROM: 'Alt <info@example.test>', EMAIL_FROM_NAME: 'SoloOffice' }), { email: 'info@example.test', name: 'SoloOffice' });
  assert.deepEqual(absenderAusUmgebung({ EMAIL_FROM: '<info@example.test>' }), { email: 'info@example.test', name: 'SoloOffice' });
});

test('Absender: ohne EMAIL_FROM gilt SMTP_USER', () => {
  assert.deepEqual(absenderAusUmgebung({ SMTP_USER: 'smtp@example.test' }), { email: 'smtp@example.test', name: 'SoloOffice' });
});

test('Absender: der Umschlag-Absender ist die reine Adresse (Regression „Sender verify failed“)', async () => {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const s = absenderAusUmgebung({ EMAIL_FROM: 'SoloOffice <info@example.test>', EMAIL_FROM_NAME: 'SoloOffice' });
  for (const from of [`"${s.name}" <${s.email}>`, { name: s.name, address: s.email }]) {
    const info = await transport.sendMail({ from, to: 'kunde@example.test', subject: 'x', text: 'x' });
    assert.equal(info.envelope.from, 'info@example.test');
  }
});
