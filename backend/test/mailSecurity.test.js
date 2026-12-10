import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import {
  MailGuardError,
  checkDocumentContent,
  normaliseRecipients,
  resetMailQuotaForTests,
  safeAttachments,
  safeCustomText,
  takeWorkspaceMailQuota,
} from '../utils/mailGuard.js';
import { assertSmtpTarget, isPrivateAddress, smtpTargetsRestricted } from '../utils/smtpTarget.js';
import { customerMailInstanceFallbackAllowed, sendAccountEmail } from '../services/emailService.js';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const HOSTED = { CONTROL_PLANE_URL: 'http://cp:4100', CONTROL_PLANE_INTERNAL_SECRET: 's'.repeat(40) };

test('Empfänger: Duplikate fallen weg, Zeilenumbrüche und Listen werden abgelehnt', () => {
  assert.deepEqual(normaliseRecipients(['a@example.com', 'A@example.com ', 'b@example.com']), ['a@example.com', 'b@example.com']);
  assert.throws(() => normaliseRecipients('a@example.com\nbcc: x@example.com'), MailGuardError);
  assert.throws(() => normaliseRecipients(['kein-mail']), MailGuardError);
  assert.throws(() => normaliseRecipients([]), MailGuardError);
  assert.throws(() => normaliseRecipients(Array.from({ length: 11 }, (_, i) => `u${i}@example.com`)), /Höchstens 10/);
});

test('Freitext wird maskiert und begrenzt', () => {
  assert.equal(safeCustomText(''), null);
  assert.equal(safeCustomText('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.throws(() => safeCustomText('x'.repeat(5001)), MailGuardError);
  assert.throws(() => safeCustomText({ a: 1 }), MailGuardError);
});

test('Hauptdokument muss ein PDF sein, Zusatzanhänge werden am Inhalt erkannt', () => {
  assert.equal(checkDocumentContent(PDF), PDF);
  assert.throws(() => checkDocumentContent(Buffer.from('<html><script>1</script></html>')), MailGuardError);
  const [ok] = safeAttachments([{ name: 'beleg.pdf', content: PDF.toString('base64'), contentType: 'text/html' }]);
  assert.equal(ok.contentType, 'application/pdf');
  assert.throws(() => safeAttachments([{ name: 'x.html', content: Buffer.from('<html><script>1</script></html>').toString('base64') }]), MailGuardError);
  assert.throws(() => safeAttachments(Array.from({ length: 6 }, () => ({ name: 'a.pdf', content: PDF.toString('base64') }))), /Höchstens 5/);
});

test('Mailkontingent je Workspace und Stunde', () => {
  resetMailQuotaForTests();
  const now = 1_000_000;
  takeWorkspaceMailQuota('w1', 60, { now });
  assert.throws(() => takeWorkspaceMailQuota('w1', 1, { now: now + 1000 }), error => error instanceof MailGuardError && error.status === 429);
  takeWorkspaceMailQuota('w2', 1, { now });
  takeWorkspaceMailQuota('w1', 1, { now: now + 61 * 60 * 1000 });
  resetMailQuotaForTests();
});

test('SMTP-Ziele: private Adressen sind gesperrt, öffentliche erlaubt', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.5', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1']) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of ['93.184.216.34', '2606:4700:4700::1111']) assert.equal(isPrivateAddress(address), false, address);
});

test('SMTP-Ziele bleiben ohne Control Plane gesperrt, auch bei geschlossener Registrierung (SO-89)', async () => {
  for (const env of [{ SOLOOFFICE_HOSTED: 'true' }, { SOLOOFFICE_HOSTED: 'true', SIGNUP_ENABLED: 'false' }, { SIGNUP_ENABLED: 'true' }]) {
    assert.equal(smtpTargetsRestricted(env), true, JSON.stringify(env));
    await assert.rejects(assertSmtpTarget('127.0.0.1', 587, { env, lookup: async () => [] }), /öffentliche Adresse/);
  }
});

test('SMTP-Ziele werden nur im gehosteten Betrieb geprüft', async () => {
  assert.equal(smtpTargetsRestricted({}), false);
  assert.equal(smtpTargetsRestricted(HOSTED), true);
  assert.equal(smtpTargetsRestricted({ ...HOSTED, SMTP_ALLOW_PRIVATE_TARGETS: 'true' }), false);
  await assertSmtpTarget('mail.intern.example', 25, { env: {}, lookup: async () => { throw new Error('kein Aufruf'); } });
  const publicLookup = async () => [{ address: '93.184.216.34' }];
  await assertSmtpTarget('smtp.example.com', 587, { env: HOSTED, lookup: publicLookup });
  await assert.rejects(assertSmtpTarget('smtp.example.com', 22, { env: HOSTED, lookup: publicLookup }), /Port/);
  await assert.rejects(assertSmtpTarget('localhost', 587, { env: HOSTED, lookup: publicLookup }), /öffentliche Adresse/);
  await assert.rejects(assertSmtpTarget('127.0.0.1', 587, { env: HOSTED, lookup: publicLookup }), /öffentliche Adresse/);
  await assert.rejects(assertSmtpTarget('smtp.example.com', 587, { env: HOSTED, lookup: async () => [{ address: '93.184.216.34' }, { address: '10.0.0.7' }] }), /öffentliche Adresse/);
  await assert.rejects(assertSmtpTarget('gibt-es-nicht.example', 587, { env: HOSTED, lookup: async () => { throw new Error('ENOTFOUND'); } }), /aufgelöst/);
});

test('Kundenmail-Rückfall auf den Instanz-SMTP: gehostet aus, Self-Hosting an, Schalter überschreibt', () => {
  assert.equal(customerMailInstanceFallbackAllowed({}), true);
  assert.equal(customerMailInstanceFallbackAllowed(HOSTED), false);
  assert.equal(customerMailInstanceFallbackAllowed({ ...HOSTED, CUSTOMER_MAIL_INSTANCE_FALLBACK: 'true' }), true);
  assert.equal(customerMailInstanceFallbackAllowed({ CUSTOMER_MAIL_INSTANCE_FALLBACK: 'false' }), false);
});

test('Kontomails laufen über den Instanz-SMTP und nie über einen Workspace-SMTP', async t => {
  const sent = [];
  t.mock.method(nodemailer, 'createTransport', options => ({ sendMail: async message => { sent.push({ options, message }); return { messageId: 'x' }; } }));
  const env = { SMTP_HOST: 'smtp.instanz.example', SMTP_PORT: '587', SMTP_USER: 'info@instanz.example', SMTP_PASS: 'pw', EMAIL_FROM: 'info@instanz.example', ...HOSTED };
  await sendAccountEmail({ fallbackWorkspaceId: 'w1', to: 'kunde@example.com', subject: 'Reset', text: 'Link' }, { env, workspaceCount: async () => { throw new Error('kein Aufruf'); } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].options.host, 'smtp.instanz.example');
  assert.equal(sent[0].message.to, 'kunde@example.com');
});

test('Ohne Instanz-SMTP gibt es keine Kontomail, außer bei einer Einzel-Installation', async t => {
  t.mock.method(nodemailer, 'createTransport', () => { throw new Error('kein Transport erwartet'); });
  await assert.rejects(
    sendAccountEmail({ fallbackWorkspaceId: 'w1', to: 'a@example.com', subject: 's', text: 't' }, { env: HOSTED, workspaceCount: async () => 1 }),
    /Kontomails brauchen einen Mailserver der Instanz/,
  );
  await assert.rejects(
    sendAccountEmail({ fallbackWorkspaceId: 'w1', to: 'a@example.com', subject: 's', text: 't' }, { env: {}, workspaceCount: async () => 3 }),
    /Kontomails brauchen einen Mailserver der Instanz/,
  );
});
