import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { pool } from '../../database.js';
import { decideBetaRequest, submitBetaRequest } from '../../services/betaRequests.js';
import { signupStatus, startSignup, verifySignup } from '../../services/localSignup.js';
import { deleteWorkspaceData } from '../../services/workspaceDeletion.js';
import { runWithRequestContext } from '../../utils/requestContext.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Registrierungs-Integrationstests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const suffix = randomUUID().slice(0, 8);
const ENV = { APP_BASE_URL: 'https://app.example.test', EXPOSE_INVITATION_TOKENS: 'true', SIGNUP_REGISTRATION_MODE: 'invite_only', BETA_REQUEST_EMAIL: 'beta@example.invalid' };
const mails = [];
const send = async mail => { mails.push(mail); return { sent: true }; };
const emails = new Set();

function adresse(name) {
  const value = `${name}-${suffix}@example.invalid`;
  emails.add(value);
  return value;
}

after(async () => {
  try {
    const { rows } = await pool.query('SELECT workspace_id FROM signup_registrations WHERE email = ANY($1::text[]) AND workspace_id IS NOT NULL', [[...emails]]);
    for (const { workspace_id: workspaceId } of rows) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await runWithRequestContext({ workspaceId }, () => deleteWorkspaceData(client, workspaceId));
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally { client.release(); }
    }
    const keys = "SELECT 'fachapp-signup:' || id FROM signup_registrations WHERE email = ANY($1::text[])";
    await pool.query(`DELETE FROM control_plane_audit_events WHERE idempotency_key IN (${keys})`, [[...emails]]);
    await pool.query(`DELETE FROM control_plane_requests WHERE idempotency_key IN (${keys})`, [[...emails]]);
    await pool.query('DELETE FROM signup_registrations WHERE email = ANY($1::text[])', [[...emails]]);
    await pool.query('DELETE FROM beta_requests WHERE email = ANY($1::text[])', [[...emails]]);
    await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [[...emails]]);
  } finally {
    await pool.end();
  }
});

const linkToken = (text, parameter) => text.match(new RegExp(`[?&]${parameter}=([A-Za-z0-9_%-]+)`))?.[1];

test('Beta-Anfrage annehmen, Einladung einlösen, Adresse bestätigen: Workspace mit Eigentümer-Einladung entsteht', async () => {
  const email = adresse('beta');
  await submitBetaRequest({ kind: 'einladung', email, usage: 'allein', message: 'Hallo' }, { env: ENV, send });
  const request = (await pool.query('SELECT * FROM beta_requests WHERE email = $1', [email])).rows[0];
  assert.equal(request.status, 'offen');
  assert.ok(request.confirmation_sent_at);

  const vorgangId = randomUUID();
  mails.length = 0;
  const { anfrage } = await decideBetaRequest({ requestId: request.id, vorgangId, entscheidung: 'annehmen', akteur: 'Integrationstest' }, { env: ENV, send });
  assert.equal(anfrage.status, 'angenommen');
  assert.ok(anfrage.einladungVersendet);
  const inviteToken = linkToken(mails[0].text, 'einladung');
  assert.ok(inviteToken);

  // Ohne Code oder mit fremdem Code: abgelehnt.
  await assert.rejects(startSignup({ email: adresse('ohne'), name: 'Ohne Code', acceptTerms: true, acceptPrivacy: true }, { env: ENV, send }), error => error.code === 'INVITE_REQUIRED');
  await assert.rejects(startSignup({ email: adresse('fremd'), name: 'Fremd', acceptTerms: true, acceptPrivacy: true, inviteToken: 'x'.repeat(40) }, { env: ENV, send }), error => error.code === 'INVITE_INVALID');

  mails.length = 0;
  const start = await startSignup({ email, name: 'Beta Test GmbH', acceptTerms: true, acceptPrivacy: true, inviteToken }, { env: ENV, send });
  assert.equal(start.ok, true);
  assert.ok(start.verificationToken);
  assert.match(mails[0].text, /\?verify=/);

  const eingeloest = (await pool.query('SELECT invite_redeemed_at FROM beta_requests WHERE id = $1', [request.id])).rows[0];
  assert.ok(eingeloest.invite_redeemed_at, 'einladungEingeloest ist gesetzt');
  // Einmal nutzbar: zweite Registrierung mit demselben Code scheitert.
  await assert.rejects(startSignup({ email: adresse('zweit'), name: 'Zweit', acceptTerms: true, acceptPrivacy: true, inviteToken }, { env: ENV, send }), error => error.code === 'INVITE_EXHAUSTED');

  mails.length = 0;
  const verified = await verifySignup({ token: start.verificationToken }, { env: ENV, send });
  assert.equal(verified.next, 'workspace');
  const status = await signupStatus({ token: verified.statusToken }, { env: ENV, send });
  assert.equal(status.state, 'invitation_sent');
  assert.match(status.ownerInvitation.link, /\?invite=/);
  assert.equal(mails.length, 1, 'genau eine Eigentümer-Einladung');

  const registration = (await pool.query('SELECT workspace_id, provisioning_state FROM signup_registrations WHERE email = $1', [email])).rows[0];
  assert.equal(registration.provisioning_state, 'created');
  const workspace = (await pool.query('SELECT name FROM workspaces WHERE id = $1', [registration.workspace_id])).rows[0];
  assert.equal(workspace.name, 'Beta Test GmbH');

  // Erneut bestätigen geht nicht, Status bleibt stabil und schickt keine zweite Mail.
  await assert.rejects(verifySignup({ token: start.verificationToken }, { env: ENV, send }), error => error.code === 'VERIFICATION_INVALID');
  assert.equal((await signupStatus({ token: verified.statusToken }, { env: ENV, send })).state, 'invitation_sent');
  assert.equal(mails.length, 1);
});

test('Offener Modus: Registrierung ohne Code, gleiche Antwort für bekannte Adresse', async () => {
  const env = { ...ENV, SIGNUP_REGISTRATION_MODE: 'open' };
  const email = adresse('offen');
  const first = await startSignup({ email, name: 'Offen GmbH', acceptTerms: true, acceptPrivacy: true }, { env, send });
  const second = await startSignup({ email, name: 'Offen GmbH', acceptTerms: true, acceptPrivacy: true }, { env, send });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  // Innerhalb der Minute keine zweite Mail und kein neues Token.
  assert.equal(second.verificationToken, undefined);
});
