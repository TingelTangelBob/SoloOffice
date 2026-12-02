/**
 * Registrierung, Einladungscodes und Beta-Anfragen in der Fachapp
 * (Plan „Control Plane ablösen“, Phase 4 ohne Stripe).
 *
 * Bisher lagen Konto, Bestätigung und Einladungscodes im Control Plane. Nach
 * E1 gibt es kein eigenes Kundenkonto: Eine Registrierung führt nach der
 * Bestätigung der Adresse direkt zu einem Workspace mit Eigentümer-Einladung.
 *
 * Die Tabellen enthalten keine Fachdaten eines Workspaces und werden vor der
 * Anmeldung gebraucht. Sie stehen deshalb wie die Verwaltungstabellen aus
 * Migration 040 bewusst außerhalb der Workspace-RLS. Tokens und Codes liegen
 * nur als SHA-256-Hash vor.
 *
 * Läuft auch auf leerer Datenbank und im Self-Hosting. Dort bleiben die
 * Tabellen leer, weil Registrierung und Beta-Anfragen ausgeschaltet sind.
 */
export const name = '068_signup_and_beta_requests';

export async function up(client) {
  await client.query(`CREATE TABLE registration_invites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash CHAR(64) UNIQUE NOT NULL,
    email VARCHAR(254),
    max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 1000),
    uses INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0),
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    note VARCHAR(500),
    created_by VARCHAR(200),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);

  await client.query(`CREATE TABLE signup_registrations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(254) NOT NULL,
    name VARCHAR(120) NOT NULL,
    invite_id UUID REFERENCES registration_invites(id) ON DELETE SET NULL,
    verification_token_hash CHAR(64) UNIQUE,
    verification_expires_at TIMESTAMPTZ,
    verification_sent_at TIMESTAMPTZ,
    verified_at TIMESTAMPTZ,
    status_token_hash CHAR(64) UNIQUE,
    status_token_expires_at TIMESTAMPTZ,
    workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
    provisioning_state VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (provisioning_state IN ('pending','created','failed')),
    provisioning_error VARCHAR(80),
    consent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await client.query('CREATE UNIQUE INDEX signup_registrations_email_idx ON signup_registrations (LOWER(email))');
  await client.query('CREATE INDEX signup_registrations_workspace_idx ON signup_registrations (workspace_id) WHERE workspace_id IS NOT NULL');

  await client.query(`CREATE TABLE beta_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('einladung','warteliste')),
    email VARCHAR(254) NOT NULL,
    usage VARCHAR(20) CHECK (usage IN ('allein','team')),
    message VARCHAR(2000),
    status VARCHAR(20) NOT NULL DEFAULT 'offen' CHECK (status IN ('offen','angenommen','abgelehnt')),
    decided_at TIMESTAMPTZ,
    decided_by VARCHAR(200),
    invite_id UUID REFERENCES registration_invites(id) ON DELETE SET NULL,
    invite_sent_at TIMESTAMPTZ,
    invite_expires_at TIMESTAMPTZ,
    invite_redeemed_at TIMESTAMPTZ,
    confirmation_sent_at TIMESTAMPTZ,
    operator_mail_sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await client.query('CREATE INDEX beta_requests_status_idx ON beta_requests (status, created_at DESC)');
  await client.query('CREATE INDEX beta_requests_email_idx ON beta_requests (LOWER(email), confirmation_sent_at)');
  await client.query('CREATE INDEX beta_requests_invite_idx ON beta_requests (invite_id) WHERE invite_id IS NOT NULL');

  // Vorgänge aus dem BP-Dashboard: gleiche vorgangId mit gleichem Inhalt ist
  // eine Wiederholung, mit anderem Inhalt ein Konflikt.
  await client.query(`CREATE TABLE beta_request_operations (
    vorgang_id UUID PRIMARY KEY,
    request_id UUID NOT NULL REFERENCES beta_requests(id) ON DELETE CASCADE,
    operation VARCHAR(20) NOT NULL CHECK (operation IN ('entscheidung','einladung-erneut')),
    request_hash CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

export async function down(client) {
  await client.query('DROP TABLE IF EXISTS beta_request_operations');
  await client.query('DROP TABLE IF EXISTS beta_requests');
  await client.query('DROP TABLE IF EXISTS signup_registrations');
  await client.query('DROP TABLE IF EXISTS registration_invites');
}
