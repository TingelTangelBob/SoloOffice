/**
 * Serialize allocation of a workspace-scoped document number until the
 * surrounding transaction ends.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} documentType
 * @param {number} year
 */
export async function lockDocumentNumber(client, documentType, year) {
  const workspaceResult = await client.query(
    "SELECT COALESCE(NULLIF(current_setting('app.workspace_id', true), ''), 'global') AS workspace_id",
  );
  const workspaceId = workspaceResult.rows[0]?.workspace_id || 'global';
  await client.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    [`solooffice:document-number:${workspaceId}:${year}:${documentType}`],
  );
}

// Nach einem Import oder mehreren Einfügungen in derselben Transaktion steht
// der höchste Zähler nicht unbedingt am zuletzt angelegten Datensatz.
export async function nextDocumentNumber(client, documentType, year) {
  const isQuote = documentType === 'quote';
  if (!isQuote && documentType !== 'job') throw new TypeError('Unbekannte Dokumentart.');
  const prefix = `${isQuote ? 'AN' : 'AB'}-${year}-`;
  await lockDocumentNumber(client, documentType, year);
  const sql = isQuote
    ? 'SELECT COALESCE(MAX(substring(quote_number FROM $1::text)::numeric), 0) + 1 AS counter FROM quotes WHERE quote_number LIKE $2'
    : 'SELECT COALESCE(MAX(substring(job_number FROM $1::text)::numeric), 0) + 1 AS counter FROM job_entries WHERE job_number LIKE $2';
  const result = await client.query(sql, [`^${prefix}([0-9]+)$`, `${prefix}%`]);
  return prefix + String(result.rows[0].counter).padStart(3, '0');
}
