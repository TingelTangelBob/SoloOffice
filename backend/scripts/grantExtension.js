/**
 * Zusatzfunktion ohne Zahlung freischalten, etwa für Testkunden oder den eigenen Shop:
 *
 *   node scripts/grantExtension.js <workspace-id oder -slug> <erweiterung> [--until JJJJ-MM-TT]
 *   node scripts/grantExtension.js <workspace-id oder -slug> <erweiterung> --revoke
 *
 * `--until` nennt den letzten Tag. Gebuchte Zusatzfunktionen ändert das Skript nicht.
 */
import { pathToFileURL } from 'node:url';
import { EXTENSION_CATALOG, getExtensionDefinition } from '../shared/extensions.js';
import { billingMidnight } from '../utils/billingConfig.js';

export function parseGrantArguments([workspace, extensionId, ...options], catalog = EXTENSION_CATALOG) {
  if (!workspace || !extensionId || workspace.startsWith('--')) throw new Error('Aufruf: node scripts/grantExtension.js <workspace> <erweiterung> [--until JJJJ-MM-TT | --revoke]');
  if (getExtensionDefinition(extensionId, catalog)?.billing !== 'addon') throw new Error(`„${extensionId}“ ist keine Zusatzfunktion.`);
  if (options.length === 1 && options[0] === '--revoke') return { workspace, extensionId, revoke: true, endsAt: null };
  if (options.length === 0) return { workspace, extensionId, revoke: false, endsAt: null };
  const lastDay = options.length === 2 && options[0] === '--until' ? billingMidnight(options[1]) : null;
  if (!lastDay) throw new Error('Erlaubt sind --until JJJJ-MM-TT oder --revoke.');
  // Ende ist Mitternacht nach dem letzten Tag, auch über die Zeitumstellung.
  const nextDay = new Date(Date.parse(options[1]) + 86_400_000).toISOString().slice(0, 10);
  return { workspace, extensionId, revoke: false, endsAt: billingMidnight(nextDay) };
}

export async function grantExtension(db, { workspace, extensionId, revoke, endsAt }) {
  const found = (await db.query('SELECT id, name FROM workspaces WHERE id::text = $1 OR slug = $1', [workspace])).rows;
  if (found.length !== 1) throw new Error('Workspace nicht gefunden.');
  if (revoke) {
    await db.query("DELETE FROM workspace_extension_entitlements WHERE workspace_id = $1 AND extension_id = $2 AND source = 'grant'", [found[0].id, extensionId]);
  } else {
    await db.query(`
      INSERT INTO workspace_extension_entitlements (workspace_id, extension_id, source, ends_at) VALUES ($1, $2, 'grant', $3)
      ON CONFLICT (workspace_id, extension_id, source) DO UPDATE SET ends_at = EXCLUDED.ends_at, updated_at = NOW()`, [found[0].id, extensionId, endsAt]);
  }
  return found[0];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { pool } = await import('../database.js');
  try {
    const grant = parseGrantArguments(process.argv.slice(2));
    const workspace = await grantExtension(pool, grant);
    console.log(`${workspace.name}: ${grant.extensionId} ${grant.revoke ? 'ist nicht mehr freigeschaltet' : 'ist freigeschaltet'}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
