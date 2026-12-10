/**
 * Abrechnung über Stripe direkt in der Fachapp (SO-92), je Workspace eine Zeile.
 *
 * Stripe bleibt die Quelle der Wahrheit; die Zeile ist der zuletzt abgeglichene
 * Stand. Sie enthält keine Fachdaten und wird vom Webhook ohne Sitzung gelesen,
 * steht deshalb wie die Tabellen aus Migration 068 außerhalb der Workspace-RLS.
 * Im Self-Hosting bleibt die Tabelle leer.
 */
export const name = '075_workspace_billing';

export async function up(client) {
  await client.query(`CREATE TABLE workspace_billing (
    workspace_id UUID PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    livemode BOOLEAN NOT NULL DEFAULT FALSE,
    stripe_customer_id VARCHAR(80) UNIQUE,
    stripe_subscription_id VARCHAR(80) UNIQUE,
    checkout_session_id VARCHAR(120),
    plan_id VARCHAR(20),
    status VARCHAR(30),
    ended_unpaid BOOLEAN NOT NULL DEFAULT FALSE,
    ended_at TIMESTAMPTZ,
    current_period_end TIMESTAMPTZ,
    cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
    discount_percent INTEGER NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
    discount_forfeited_at TIMESTAMPTZ,
    grace_until TIMESTAMPTZ,
    locked_at TIMESTAMPTZ,
    billing_profile JSONB,
    synced_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await client.query('CREATE INDEX workspace_billing_sync_idx ON workspace_billing (synced_at) WHERE stripe_subscription_id IS NOT NULL');
}

export async function down(client) {
  await client.query('DROP TABLE IF EXISTS workspace_billing');
}
