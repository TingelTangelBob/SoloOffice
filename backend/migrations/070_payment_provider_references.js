/** Durable provider references remain unique within each workspace, including voided entries. */
export const name = '070_payment_provider_references';

export async function up(client) {
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS euer_payment_provider_reference_unique
    ON euer_entries (workspace_id, external_reference)
    WHERE external_reference LIKE 'psp:v1:%'`);
}

export async function down(client) {
  await client.query('DROP INDEX IF EXISTS euer_payment_provider_reference_unique');
}
