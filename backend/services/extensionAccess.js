import { pool } from '../database.js';
import { EXTENSION_CATALOG, extensionAccess } from '../shared/extensions.js';
import { hostedInstance } from '../utils/signupConfig.js';
import { createBillingService } from './billing.js';

/** Lädt, was die Regel in shared/extensions/access.js für einen Workspace braucht. */
export function createExtensionAccessService({ env = process.env, db = pool, catalog = EXTENSION_CATALOG, billing = createBillingService({ env, db, catalog }), now = () => new Date() } = {}) {
  /** Nur Zusatzfunktionen brauchen Abo und Freischaltungen; sonst keine Abfrage. */
  async function contextFor(workspaceId, definitions) {
    const hosted = hostedInstance(env);
    if (!hosted || !definitions.some(definition => definition.billing === 'addon')) return { hosted, entitlements: [] };
    const { rows } = await db.query('SELECT extension_id, source, ends_at FROM workspace_extension_entitlements WHERE workspace_id = $1', [workspaceId]);
    return {
      hosted,
      ...await billing.addonState(workspaceId),
      entitlements: rows.map(row => ({ extensionId: row.extension_id, source: row.source, endsAt: row.ends_at })),
    };
  }

  return {
    catalog,

    async access(workspaceId, definition) {
      return extensionAccess(definition, await contextFor(workspaceId, [definition]), now());
    },

    /** Zugang und Angebot für alle Erweiterungen, Schlüssel ist die ID. */
    async overview(workspaceId) {
      const context = await contextFor(workspaceId, catalog);
      return new Map(catalog.map(definition => [definition.id, {
        access: extensionAccess(definition, context, now()),
        offer: { bookable: Boolean(context.canBook && context.bookableIds?.includes(definition.id)), discountPercent: context.discountPercent || 0 },
      }]));
    },
  };
}

export const extensionAccessService = createExtensionAccessService();
