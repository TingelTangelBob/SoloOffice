/**
 * Erweiterung „Shop-Anbindung“ (SO-113) und eigene Nummernkreise je Geschäftsbereich.
 *
 * Schlüssel stehen nur als Hash (offene Schnittstelle) oder verschlüsselt (Webhook-Signatur)
 * in der Datenbank. `shop_orders.data` enthält die Bestellung im einheitlichen Format aus
 * backend/shared/shop/order.js.
 */
export const name = '082_shop_connections';

const workspace = "NULLIF(current_setting('app.workspace_id', true), '')::uuid";
const base = `id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFAULT (${workspace}),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;
const mail = `mail_state VARCHAR(10) NOT NULL DEFAULT 'none' CHECK (mail_state IN ('none','pending','sending','sent','failed')),
    mail_error VARCHAR(300),
    mail_at TIMESTAMPTZ`;

const TABLES = ['number_series', 'shop_connections', 'shop_orders', 'shop_refunds'];

export async function up(client) {
  await client.query(`CREATE TABLE number_series (
    ${base},
    name VARCHAR(80) NOT NULL,
    invoice_pattern VARCHAR(50) NOT NULL,
    credit_note_pattern VARCHAR(50) NOT NULL,
    start_number INTEGER NOT NULL DEFAULT 1 CHECK (start_number > 0),
    CONSTRAINT number_series_name_key UNIQUE (workspace_id, name)
  )`);
  await client.query('ALTER TABLE invoices ADD COLUMN IF NOT EXISTS number_series_id UUID REFERENCES number_series(id)');
  // Tag der Zahlung, wenn eine Rechnung beim Ausstellen schon bezahlt war.
  await client.query('ALTER TABLE invoices ADD COLUMN IF NOT EXISTS prepaid_on DATE');
  await client.query("ALTER TABLE customers ADD COLUMN IF NOT EXISTS origin VARCHAR(20) NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual','shop'))");

  await client.query(`CREATE TABLE shop_connections (
    ${base},
    name VARCHAR(80) NOT NULL,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('api','woocommerce','shopify')),
    system VARCHAR(30) NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('setup','active','paused','locked')),
    key_hash VARCHAR(64),
    key_hint VARCHAR(8),
    secret_encrypted TEXT,
    invoice_trigger VARCHAR(10) NOT NULL DEFAULT 'shipped' CHECK (invoice_trigger IN ('shipped','paid','manual')),
    payment_source VARCHAR(10) NOT NULL DEFAULT 'import' CHECK (payment_source IN ('import','shop')),
    send_mail BOOLEAN NOT NULL DEFAULT FALSE,
    number_series_id UUID REFERENCES number_series(id),
    last_event_at TIMESTAMPTZ,
    last_error VARCHAR(300),
    last_error_at TIMESTAMPTZ
  )`);
  await client.query(`CREATE TABLE shop_orders (
    ${base},
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    connection_id UUID NOT NULL REFERENCES shop_connections(id),
    external_id VARCHAR(120) NOT NULL,
    order_number VARCHAR(60) NOT NULL,
    state VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (state IN ('open','invoiced','dismissed','cancelled')),
    problem_code VARCHAR(40),
    problem_message TEXT,
    total_cents INTEGER NOT NULL DEFAULT 0,
    ordered_on DATE,
    customer_external_id VARCHAR(120),
    customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
    invoice_id UUID UNIQUE REFERENCES invoices(id) ON DELETE SET NULL,
    data JSONB NOT NULL,
    ${mail},
    CONSTRAINT shop_orders_once UNIQUE (connection_id, external_id)
  )`);
  await client.query(`CREATE TABLE shop_refunds (
    ${base},
    order_id UUID NOT NULL REFERENCES shop_orders(id) ON DELETE CASCADE,
    external_id VARCHAR(120) NOT NULL,
    state VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (state IN ('open','credited','settled')),
    problem_code VARCHAR(40),
    problem_message TEXT,
    credit_note_id UUID UNIQUE REFERENCES invoices(id) ON DELETE SET NULL,
    data JSONB NOT NULL,
    ${mail},
    CONSTRAINT shop_refunds_once UNIQUE (order_id, external_id)
  )`);
  for (const table of TABLES) {
    await client.query(`CREATE INDEX ${table}_workspace_idx ON ${table}(workspace_id)`);
    await client.query(`CREATE POLICY workspace_access_${table} ON ${table} USING (workspace_id = ${workspace}) WITH CHECK (workspace_id = ${workspace})`);
    await client.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
    await client.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
  }
  await client.query('CREATE INDEX shop_orders_customer_idx ON shop_orders(connection_id, customer_external_id)');
  await client.query("CREATE INDEX shop_orders_open_idx ON shop_orders(workspace_id) WHERE state = 'open' OR problem_code IS NOT NULL OR mail_state = 'pending'");
}

export async function down(client) {
  await client.query('DROP TABLE IF EXISTS shop_refunds');
  await client.query('DROP TABLE IF EXISTS shop_orders');
  await client.query('DROP TABLE IF EXISTS shop_connections');
  await client.query('ALTER TABLE customers DROP COLUMN IF EXISTS origin');
  await client.query('ALTER TABLE invoices DROP COLUMN IF EXISTS prepaid_on');
  await client.query('ALTER TABLE invoices DROP COLUMN IF EXISTS number_series_id');
  await client.query('DROP TABLE IF EXISTS number_series');
}
