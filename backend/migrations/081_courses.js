/**
 * Erweiterung „Kurse & Unterricht“ (SO-111): Gruppen, Teilnehmer, Beiträge,
 * SEPA-Mandate und Lastschriften. Beträge stehen in Cent und sind Endpreise.
 *
 * Fremdschlüssel ohne Löschregel sind Absicht (NO ACTION): Sie schützen im Alltag
 * und werden beim Löschen eines ganzen Workspaces erst am Ende geprüft.
 */
export const name = '081_courses';

const workspace = "NULLIF(current_setting('app.workspace_id', true), '')::uuid";
const base = `id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFAULT (${workspace}),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;

const TABLES = ['course_groups', 'course_participants', 'course_enrollments', 'course_sessions', 'course_attendance', 'course_charges', 'sepa_mandates', 'direct_debit_batches', 'direct_debit_items'];

export async function up(client) {
  await client.query(`CREATE TABLE course_groups (
    ${base},
    name VARCHAR(120) NOT NULL,
    location VARCHAR(200) NOT NULL DEFAULT '',
    starts_on DATE NOT NULL,
    ends_on DATE CHECK (ends_on >= starts_on),
    weekday SMALLINT CHECK (weekday BETWEEN 1 AND 7),
    start_time VARCHAR(5),
    end_time VARCHAR(5),
    interval_weeks SMALLINT NOT NULL DEFAULT 1 CHECK (interval_weeks BETWEEN 1 AND 8),
    capacity INTEGER CHECK (capacity > 0),
    fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
    billing_mode VARCHAR(10) NOT NULL DEFAULT 'monthly' CHECK (billing_mode IN ('monthly','once')),
    vat_mode VARCHAR(20) NOT NULL CHECK (vat_mode IN ('exempt','small_business','standard','reduced')),
    status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
    notes TEXT NOT NULL DEFAULT ''
  )`);
  await client.query(`CREATE TABLE course_participants (
    ${base},
    customer_id UUID NOT NULL REFERENCES customers(id),
    name VARCHAR(160) NOT NULL,
    birth_year SMALLINT,
    notes TEXT NOT NULL DEFAULT '',
    anonymized_at TIMESTAMPTZ
  )`);
  await client.query(`CREATE TABLE course_enrollments (
    ${base},
    group_id UUID NOT NULL REFERENCES course_groups(id),
    participant_id UUID NOT NULL REFERENCES course_participants(id) ON DELETE CASCADE,
    starts_on DATE NOT NULL,
    ends_on DATE CHECK (ends_on >= starts_on),
    fee_cents INTEGER CHECK (fee_cents >= 0),
    status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active','waitlist'))
  )`);
  await client.query(`CREATE TABLE course_sessions (
    ${base},
    group_id UUID NOT NULL REFERENCES course_groups(id) ON DELETE CASCADE,
    session_date DATE NOT NULL,
    start_time VARCHAR(5),
    end_time VARCHAR(5),
    status VARCHAR(10) NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','cancelled')),
    extra BOOLEAN NOT NULL DEFAULT FALSE,
    note TEXT NOT NULL DEFAULT '',
    UNIQUE (group_id, session_date)
  )`);
  await client.query(`CREATE TABLE course_attendance (
    ${base},
    session_id UUID NOT NULL REFERENCES course_sessions(id) ON DELETE CASCADE,
    participant_id UUID NOT NULL REFERENCES course_participants(id) ON DELETE CASCADE,
    state VARCHAR(10) NOT NULL CHECK (state IN ('present','absent','excused')),
    UNIQUE (session_id, participant_id)
  )`);
  // Mit einem gelöschten Rechnungsentwurf verschwindet der Eintrag, der Beitrag ist wieder offen.
  await client.query(`CREATE TABLE course_charges (
    ${base},
    enrollment_id UUID NOT NULL REFERENCES course_enrollments(id),
    period VARCHAR(7) NOT NULL,
    billed_period VARCHAR(7) NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    CONSTRAINT course_charges_once_per_period UNIQUE (enrollment_id, period)
  )`);
  await client.query(`CREATE TABLE sepa_mandates (
    ${base},
    customer_id UUID NOT NULL REFERENCES customers(id),
    reference VARCHAR(35) NOT NULL,
    signed_on DATE NOT NULL,
    account_holder VARCHAR(70) NOT NULL,
    iban_encrypted TEXT NOT NULL,
    iban_last4 VARCHAR(4) NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
    revoked_on DATE,
    last_collected_on DATE,
    CONSTRAINT sepa_mandates_reference_key UNIQUE (workspace_id, reference)
  )`);
  await client.query("CREATE UNIQUE INDEX sepa_mandates_one_active_idx ON sepa_mandates(customer_id) WHERE status = 'active'");
  await client.query(`CREATE TABLE direct_debit_batches (
    ${base},
    message_id VARCHAR(35) NOT NULL,
    collection_date DATE NOT NULL,
    creditor JSONB NOT NULL
  )`);
  await client.query(`CREATE TABLE direct_debit_items (
    ${base},
    batch_id UUID NOT NULL REFERENCES direct_debit_batches(id),
    invoice_id UUID NOT NULL REFERENCES invoices(id),
    mandate_id UUID NOT NULL REFERENCES sepa_mandates(id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    end_to_end_id VARCHAR(35) NOT NULL,
    account_holder VARCHAR(70) NOT NULL,
    mandate_reference VARCHAR(35) NOT NULL,
    mandate_signed_on DATE NOT NULL,
    iban_encrypted TEXT NOT NULL,
    iban_last4 VARCHAR(4) NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','paid','returned','cancelled')),
    paid_on DATE,
    returned_on DATE,
    return_reason VARCHAR(200) NOT NULL DEFAULT '',
    payment_entry_id UUID REFERENCES euer_entries(id) ON DELETE SET NULL,
    fee_entry_id UUID REFERENCES euer_entries(id) ON DELETE SET NULL
  )`);
  // Eine Rechnung wird nie zweimal gleichzeitig eingezogen.
  await client.query("CREATE UNIQUE INDEX direct_debit_items_submitted_idx ON direct_debit_items(invoice_id) WHERE status = 'submitted'");

  for (const table of TABLES) {
    await client.query(`CREATE INDEX ${table}_workspace_idx ON ${table}(workspace_id)`);
    await client.query(`CREATE POLICY workspace_access_${table} ON ${table} USING (workspace_id = ${workspace}) WITH CHECK (workspace_id = ${workspace})`);
    await client.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
    await client.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
  }
  await client.query('CREATE INDEX course_enrollments_group_idx ON course_enrollments(group_id)');
  await client.query('CREATE INDEX course_charges_invoice_idx ON course_charges(invoice_id)');

  await client.query('ALTER TABLE company ADD COLUMN IF NOT EXISTS sepa_creditor_id VARCHAR(35)');
  await client.query('ALTER TABLE invoices ADD COLUMN IF NOT EXISTS agreed_total NUMERIC(10,2)');
}

export async function down(client) {
  for (const table of [...TABLES].reverse()) await client.query(`DROP TABLE IF EXISTS ${table}`);
  await client.query('ALTER TABLE company DROP COLUMN IF EXISTS sepa_creditor_id');
  await client.query('ALTER TABLE invoices DROP COLUMN IF EXISTS agreed_total');
}
