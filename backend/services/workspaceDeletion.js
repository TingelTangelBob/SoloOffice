import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { clearWorkspaceBusinessData } from './workspaceData.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Fachdaten-Reset und Workspace-Löschung teilen die Fachdatentabelle-Reihenfolge.
// Nur die Workspace-Löschung darf den Umzugs-Claim per FK-Kaskade entfernen.

export async function deleteWorkspaceData(client, workspaceId) {
  await clearWorkspaceBusinessData(client, workspaceId);
  // Die gespeicherten Control-Plane-Antworten enthalten die Eigentümeradresse.
  // Sie dürfen eine Workspace-Löschung nicht überdauern. Die Audit-Ereignisse
  // bleiben bewusst erhalten: sie halten nur Vorgang, Kennung und Grund fest.
  await client.query('DELETE FROM control_plane_requests WHERE workspace_id = $1', [workspaceId]);
  await client.query('DELETE FROM workspace_invitations WHERE workspace_id = $1', [workspaceId]);
  await client.query('DELETE FROM sessions WHERE workspace_id = $1', [workspaceId]);
  await client.query('DELETE FROM workspace_members WHERE workspace_id = $1', [workspaceId]);
  await client.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
}

/** Konten entfernen, die zu keinem Workspace mehr gehören. Liefert die Zahl der gelöschten Konten. */
export async function deleteAccountsWithoutWorkspace(client, userIds) {
  const orphaned = 'NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.user_id = u.id)';
  // Einladungen in fremde Workspaces verweisen fest auf das einladende Konto und verfallen mit ihm.
  await client.query(`DELETE FROM workspace_invitations i USING users u WHERE i.invited_by = u.id AND u.id = ANY($1::uuid[]) AND ${orphaned}`, [userIds]);
  return (await client.query(`DELETE FROM users u WHERE u.id = ANY($1::uuid[]) AND ${orphaned}`, [userIds])).rowCount;
}

/** Sicherungsdateien des Workspaces, erst nach dem Commit der Löschung aufrufen. */
export async function removeWorkspaceBackupFiles(workspaceId) {
  const backupDir = path.join(__dirname, '../../backups');
  let filenames;
  try {
    filenames = await fs.readdir(backupDir);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const prefixes = [`backup_${workspaceId}_`, `vollbackup_${workspaceId}_`];
  await Promise.all(filenames
    .filter(filename => prefixes.some(prefix => filename.startsWith(prefix)))
    .map(filename => fs.unlink(path.join(backupDir, filename))));
}
