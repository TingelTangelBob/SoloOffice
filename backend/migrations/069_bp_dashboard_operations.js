/**
 * Vorgangs-IDs für Aufträge des BP-Dashboards, die keine eigene Tabelle haben
 * (zuerst `POST /workspaces/anlegen`, Vertrag Abschnitt 4). Gleiche
 * `vorgang_id` mit gleichem Inhalt ist eine Wiederholung, mit anderem Inhalt
 * ein Konflikt (409).
 *
 * Verwaltungstabelle ohne Workspace-Bezug, deshalb wie Migration 040 und 068
 * außerhalb der Workspace-RLS. Läuft auch auf leerer Datenbank und im
 * Self-Hosting; dort bleibt sie leer.
 */
export const name = '069_bp_dashboard_operations';

export async function up(client) {
  await client.query(`CREATE TABLE bp_dashboard_operations (
    vorgang_id UUID PRIMARY KEY,
    operation VARCHAR(40) NOT NULL,
    request_hash CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

export async function down(client) {
  await client.query('DROP TABLE IF EXISTS bp_dashboard_operations');
}
