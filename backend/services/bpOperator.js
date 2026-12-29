/**
 * Steuerung je Kunde für das BP-Dashboard (SO-123): Tarif und Erweiterungen
 * ansehen, Zusatzfunktionen freischalten, Tarif kostenlos stellen oder
 * rabattieren. Fachinhalte wie Rechnungen oder Belege werden nicht gelesen.
 */
import { pool } from '../database.js';
import { grantExtension } from '../scripts/grantExtension.js';
import { EXTENSION_CATALOG, getExtensionDefinition } from '../shared/extensions.js';
import { billingMidnight } from '../utils/billingConfig.js';
import { runWithRequestContext } from '../utils/requestContext.js';
import { createBillingService } from './billing.js';
import { createExtensionAccessService } from './extensionAccess.js';

export class KonditionenFehler extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const iso = value => (value ? new Date(value).toISOString() : null);

/** Letzter Tag (JJJJ-MM-TT) zum Zeitpunkt, an dem er endet. */
function endeDesTages(tag) {
  if (!tag) return null;
  const folgetag = new Date(Date.parse(tag) + 86_400_000);
  const ende = Number.isNaN(folgetag.getTime()) || !billingMidnight(tag) ? null : billingMidnight(folgetag.toISOString().slice(0, 10));
  if (!ende) throw new KonditionenFehler(400, 'Ungültiges Datum.');
  if (ende <= new Date()) throw new KonditionenFehler(400, 'Das Ende liegt in der Vergangenheit.');
  return ende;
}

export function createOperatorService({ env = process.env, db = pool, catalog = EXTENSION_CATALOG, billing = createBillingService({ env, db, catalog }), access = createExtensionAccessService({ env, db, catalog, billing }) } = {}) {
  async function arbeitsbereich(workspaceId) {
    const { rows } = await db.query('SELECT id, name, suspended_at, suspended_reason FROM workspaces WHERE id = $1', [workspaceId]);
    if (!rows.length) throw new KonditionenFehler(404, 'Workspace nicht gefunden.');
    return rows[0];
  }

  /** Schalterstand liegt hinter der Workspace-RLS, deshalb im Kontext des Workspaces lesen. */
  function eingeschaltet(workspaceId) {
    return runWithRequestContext({ workspaceId }, async () => {
      const client = await db.connect();
      try {
        const felder = catalog.map(definition => definition.legacyCompanyField).filter(Boolean);
        const firma = felder.length ? (await client.query(`SELECT ${felder.join(', ')} FROM company WHERE workspace_id = $1 LIMIT 1`, [workspaceId])).rows[0] || {} : {};
        const zeilen = (await client.query('SELECT extension_id, enabled FROM workspace_extensions WHERE workspace_id = $1', [workspaceId])).rows;
        const schalter = new Map(zeilen.map(zeile => [zeile.extension_id, zeile.enabled === true]));
        return new Set(catalog.filter(definition => (definition.legacyCompanyField ? firma[definition.legacyCompanyField] === true : schalter.get(definition.id))).map(definition => definition.id));
      } finally {
        client.release();
      }
    });
  }

  async function kunde(workspaceId) {
    const workspace = await arbeitsbereich(workspaceId);
    const abrechnungAktiv = billing.config.enabled;
    const abo = await billing.snapshot(workspaceId);
    const [zugang, aktiv, mitglieder, konditionen, freischaltungen] = [
      await access.overview(workspaceId),
      await eingeschaltet(workspaceId),
      (await db.query(`SELECT (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = $1)::int AS mitglieder,
        (SELECT COUNT(*) FROM workspace_invitations WHERE workspace_id = $1 AND accepted_at IS NULL AND expires_at > NOW())::int AS einladungen`, [workspaceId])).rows[0],
      (await db.query('SELECT * FROM workspace_operator_terms WHERE workspace_id = $1', [workspaceId])).rows[0],
      new Map((await db.query("SELECT extension_id, ends_at FROM workspace_extension_entitlements WHERE workspace_id = $1 AND source = 'grant'", [workspaceId])).rows.map(zeile => [zeile.extension_id, zeile])),
    ];
    return {
      id: workspace.id,
      name: workspace.name,
      gesperrt: workspace.suspended_at ? { seit: iso(workspace.suspended_at), grund: workspace.suspended_reason } : null,
      mitglieder: mitglieder.mitglieder,
      einladungen: mitglieder.einladungen,
      abrechnung: {
        aktiv: abrechnungAktiv,
        testmodus: Boolean(abo?.testMode),
        tarifName: abo?.planName ?? null,
        preisCent: abo?.priceCents ?? null,
        status: abo?.status ?? null,
        zugang: abo?.access ?? (workspace.suspended_at ? 'suspended' : 'active'),
        laufendesAbo: Boolean(abo?.running),
        kostenlosArt: abo?.freeKind ?? null,
        kostenlosBis: iso(abo?.freeUntil),
        naechsteZahlung: iso(abo?.currentPeriodEnd),
        kuendigtZumEnde: Boolean(abo?.cancelAtPeriodEnd),
        rabattProzent: abo?.discountPercent ?? 0,
      },
      konditionen: {
        kostenlos: Boolean(konditionen?.free),
        kostenlosBis: iso(konditionen?.free_until),
        rabattProzent: konditionen?.discount_percent ?? 0,
        notiz: konditionen?.note ?? null,
        geaendert: iso(konditionen?.updated_at),
        geaendertVon: konditionen?.updated_by ?? null,
      },
      erweiterungen: catalog.map(definition => {
        const stand = zugang.get(definition.id).access;
        const freischaltung = freischaltungen.get(definition.id);
        return {
          id: definition.id,
          name: definition.name,
          art: definition.billing === 'addon' ? 'zusatz' : 'enthalten',
          preisCent: definition.priceCents,
          eingeschaltet: aktiv.has(definition.id),
          nutzbar: stand.allowed,
          grund: stand.reason,
          bis: iso(stand.until),
          freischaltung: freischaltung ? { bis: iso(freischaltung.ends_at) } : null,
        };
      }),
    };
  }

  return {
    kunde,

    /** Katalog mit Zahlen: wie oft gebucht (bezahlt) und wie oft kostenlos freigeschaltet. */
    async erweiterungen() {
      const { rows } = await db.query(`
        SELECT extension_id, source, COUNT(*)::int AS anzahl FROM workspace_extension_entitlements
        WHERE ends_at IS NULL OR ends_at > NOW() GROUP BY extension_id, source`);
      const anzahl = (id, source) => rows.find(zeile => zeile.extension_id === id && zeile.source === source)?.anzahl ?? 0;
      return {
        abrechnungAktiv: billing.config.enabled,
        erweiterungen: catalog.map(definition => ({
          id: definition.id,
          name: definition.name,
          beschreibung: definition.description,
          art: definition.billing === 'addon' ? 'zusatz' : 'enthalten',
          preisCent: definition.priceCents,
          buchbar: billing.config.addons.some(addon => addon.id === definition.id),
          bezahlt: anzahl(definition.id, 'stripe'),
          freigeschaltet: anzahl(definition.id, 'grant'),
        })),
        tarife: billing.config.plans.map(plan => ({ id: plan.id, name: plan.name, preisCent: plan.priceCents })),
      };
    },

    async freischaltung({ workspaceId, extensionId, freigeschaltet, bis, akteur }) {
      if (getExtensionDefinition(extensionId, catalog)?.billing !== 'addon') throw new KonditionenFehler(404, 'Diese Zusatzfunktion gibt es nicht.');
      await arbeitsbereich(workspaceId);
      await grantExtension(db, { workspace: workspaceId, extensionId, revoke: !freigeschaltet, endsAt: freigeschaltet ? endeDesTages(bis) : null });
      await db.query('INSERT INTO control_plane_audit_events (operation, workspace_id, previous_state, next_state, reason) VALUES ($1, $2, $3, $4, $5)',
        ['extension-grant', workspaceId, null, freigeschaltet ? 'granted' : 'revoked', `${extensionId} durch ${akteur}`]);
      return kunde(workspaceId);
    },

    async konditionen({ workspaceId, kostenlos, kostenlosBis, rabattProzent, notiz, akteur }) {
      await billing.setOperatorTerms(workspaceId, {
        free: kostenlos, freeUntil: kostenlos ? endeDesTages(kostenlosBis) : null, discountPercent: rabattProzent, note: notiz, actor: akteur,
      });
      return kunde(workspaceId);
    },

    /** Kurzangaben für die Kundenliste, je Workspace. */
    async kurzangaben(workspaceIds) {
      if (!workspaceIds.length) return new Map();
      const [abos, konditionen, rechte] = [
        billing.config.enabled
          ? (await db.query('SELECT workspace_id, plan_id, status FROM workspace_billing WHERE workspace_id = ANY($1::uuid[]) AND livemode = $2', [workspaceIds, billing.config.livemode])).rows : [],
        (await db.query('SELECT workspace_id, free, free_until, discount_percent FROM workspace_operator_terms WHERE workspace_id = ANY($1::uuid[])', [workspaceIds])).rows,
        (await db.query('SELECT workspace_id, extension_id, source FROM workspace_extension_entitlements WHERE workspace_id = ANY($1::uuid[]) AND (ends_at IS NULL OR ends_at > NOW())', [workspaceIds])).rows,
      ];
      return new Map(workspaceIds.map(id => {
        const abo = abos.find(zeile => zeile.workspace_id === id && ['active', 'trialing', 'past_due', 'unpaid', 'paused'].includes(zeile.status));
        const eigene = konditionen.find(zeile => zeile.workspace_id === id);
        const namen = source => rechte.filter(zeile => zeile.workspace_id === id && zeile.source === source)
          .map(zeile => getExtensionDefinition(zeile.extension_id, catalog)?.name ?? zeile.extension_id);
        return [id, {
          tarif: abo ? billing.config.plans.find(plan => plan.id === abo.plan_id)?.name ?? abo.plan_id : null,
          kostenlos: billing.freeByOperator(eigene),
          rabattProzent: eigene?.discount_percent ?? 0,
          bezahlt: namen('stripe'),
          freigeschaltet: namen('grant'),
        }];
      }));
    },
  };
}

export const operatorService = createOperatorService();
