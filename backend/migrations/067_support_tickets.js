/**
 * Support-Tickets in der Fachapp (Plan „Control Plane ablösen“, Phase 2).
 *
 * Bisher führte das Control Plane die Tickets; die Fachapp reichte nur durch.
 * Nach E1 ist der Workspace das Kundenkonto, deshalb hängen Tickets und
 * Nachrichten am Workspace und am anfragenden Benutzer.
 *
 * Zugriff:
 * - Aus einer Nutzersitzung gilt die übliche Workspace-RLS.
 * - Der private BP-Dashboard-Listener liest und beantwortet Tickets aller
 *   Workspaces. Er setzt dafür transaktionslokal `app.operator_scope` auf
 *   `bp-dashboard` (services/supportTickets.js). Keine Route der öffentlichen
 *   App setzt diesen Wert.
 * - Antwortvorlagen gehören dem Betreiber und sind nur in diesem Bereich sichtbar.
 *
 * Tickets sind keine Fachdaten: Sie stehen weder im Workspace-Backup noch
 * werden sie beim Zurücksetzen geleert. Mit dem Workspace verschwinden sie
 * über ON DELETE CASCADE.
 *
 * Läuft auch auf leerer Datenbank und im Self-Hosting; dort bleiben die
 * Tabellen leer, solange kein Support eingerichtet ist.
 */
export const name = '067_support_tickets';

const workspaceExpression = "NULLIF(current_setting('app.workspace_id', true), '')::uuid";
const operatorExpression = "current_setting('app.operator_scope', true) = 'bp-dashboard'";

export async function up(client) {
  await client.query(`CREATE TABLE support_tickets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_number BIGSERIAL UNIQUE NOT NULL,
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFAULT (${workspaceExpression}),
    requester_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    subject VARCHAR(200) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','resolved','closed')),
    priority VARCHAR(20) NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
    category VARCHAR(20) NOT NULL DEFAULT 'question' CHECK (category IN ('question','bug','billing','feature','other')),
    source VARCHAR(20) NOT NULL DEFAULT 'fachapp' CHECK (source IN ('fachapp','admin')),
    workspace_name VARCHAR(255),
    requester_email VARCHAR(255),
    requester_name VARCHAR(200),
    app_version VARCHAR(40),
    context JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_customer_message_at TIMESTAMPTZ,
    last_admin_message_at TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    closed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await client.query('CREATE INDEX support_tickets_workspace_idx ON support_tickets(workspace_id, updated_at DESC)');
  await client.query('CREATE INDEX support_tickets_updated_idx ON support_tickets(updated_at DESC, id)');
  await client.query('CREATE INDEX support_tickets_status_idx ON support_tickets(status)');

  await client.query(`CREATE TABLE support_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFAULT (${workspaceExpression}),
    author_type VARCHAR(20) NOT NULL CHECK (author_type IN ('customer','admin')),
    author_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    author_name VARCHAR(200),
    author_email VARCHAR(255),
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
    internal BOOLEAN NOT NULL DEFAULT FALSE,
    email_sent_at TIMESTAMPTZ,
    email_error VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await client.query('CREATE INDEX support_messages_ticket_idx ON support_messages(ticket_id, created_at)');

  await client.query(`CREATE TABLE support_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(120) NOT NULL,
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);

  for (const table of ['support_tickets', 'support_messages']) {
    await client.query(`CREATE POLICY ${table}_workspace_access ON ${table}
      USING (workspace_id = ${workspaceExpression} OR ${operatorExpression})
      WITH CHECK (workspace_id = ${workspaceExpression} OR ${operatorExpression})`);
  }
  await client.query(`CREATE POLICY support_templates_operator_access ON support_templates
    USING (${operatorExpression}) WITH CHECK (${operatorExpression})`);
  for (const table of ['support_tickets', 'support_messages', 'support_templates']) {
    await client.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
    await client.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
  }
}

export async function down(client) {
  await client.query('DROP TABLE IF EXISTS support_messages');
  await client.query('DROP TABLE IF EXISTS support_tickets');
  await client.query('DROP TABLE IF EXISTS support_templates');
}
