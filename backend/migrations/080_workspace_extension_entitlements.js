/**
 * Freigeschaltete Zusatzfunktionen je Workspace (SO-110).
 *
 * `stripe` schreibt nur der Abgleich mit Stripe, `grant` nur der Betreiber
 * (scripts/grantExtension.js). Wie `workspace_billing` steht die Tabelle außerhalb
 * der Workspace-RLS und gehört nicht ins Backup: Ein Nutzer darf sich weder über
 * die API noch über eine Wiederherstellung selbst freischalten.
 * Im Self-Hosting bleibt sie leer, dort sind Zusatzfunktionen ohne Buchung nutzbar.
 */
export const name = '080_workspace_extension_entitlements';

export async function up(client) {
  await client.query(`CREATE TABLE workspace_extension_entitlements (
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    extension_id VARCHAR(80) NOT NULL,
    source VARCHAR(20) NOT NULL CHECK (source IN ('stripe', 'grant')),
    ends_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, extension_id, source)
  )`);
}

export async function down(client) {
  await client.query('DROP TABLE IF EXISTS workspace_extension_entitlements');
}
