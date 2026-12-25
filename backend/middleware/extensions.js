import { query } from '../database.js';
import { extensionAccessService } from '../services/extensionAccess.js';
import { getExtensionDefinition } from '../shared/extensions.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Liest den aktivierten Zustand im aktuellen Workspace. */
export async function isExtensionEnabled(workspaceId, id, queryFn = query, catalog = undefined) {
  const definition = getExtensionDefinition(id, catalog);
  if (!definition || !workspaceId) return false;

  if (definition.legacyCompanyField) {
    const result = await queryFn(
      `SELECT ${definition.legacyCompanyField} AS enabled FROM company WHERE workspace_id = $1 LIMIT 1`,
      [workspaceId],
    );
    return result.rows[0]?.enabled === true;
  }

  const result = await queryFn(
    'SELECT enabled FROM workspace_extensions WHERE workspace_id = $1 AND extension_id = $2',
    [workspaceId, id],
  );
  return result.rows[0]?.enabled === true;
}

/**
 * Schützt die Routen einer Erweiterung. Ausgeschaltet: alles gesperrt.
 * Zusatzfunktion nicht (mehr) gebucht: Lesen bleibt möglich, Schreiben nicht.
 */
export function requireExtension(id, queryFn = query, { service = extensionAccessService } = {}) {
  const definition = getExtensionDefinition(id, service.catalog);
  // Ein Tippfehler soll beim Start auffallen und nicht still alles sperren.
  if (!definition) throw new Error(`Unbekannte Erweiterung: ${id}`);
  return async (req, res, next) => {
    try {
      const workspaceId = req.auth?.workspaceId;
      if (!await isExtensionEnabled(workspaceId, id, queryFn, service.catalog)) {
        return res.status(403).json({ error: 'Diese Erweiterung ist nicht aktiviert.', code: 'EXTENSION_DISABLED' });
      }
      if (definition.billing === 'addon' && !SAFE_METHODS.has(req.method)) {
        const access = await service.access(workspaceId, definition);
        if (!access.allowed) {
          return res.status(403).json({
            error: `${definition.name} ist nicht gebucht. Vorhandene Daten bleiben sichtbar. Zum Weiterarbeiten buchen Sie die Zusatzfunktion unter Einstellungen → Erweiterungen.`,
            code: 'EXTENSION_BOOKING_REQUIRED',
          });
        }
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}
