import { hostedStart } from '../utils/billingConfig.js';
import { hostedInstance } from '../utils/signupConfig.js';
import logger from '../utils/logger.js';
import { withOperatorScope } from './supportTickets.js';

/**
 * Löschfristen für eigene Daten des Betreibers im gehosteten Angebot (SO-115).
 * Die Fristen stehen so in der Datenschutzerklärung (Abschnitte 5, 7.2 und 7.8);
 * wer hier etwas ändert, muss auch dort ändern. Daten der Kunden in ihren
 * Workspaces fasst dieser Lauf nie an. Im Selbstbetrieb läuft er nicht.
 *
 * Sitzungen löscht services/sessionMaintenance.js.
 */
const RULES = {
  // Gezählt ab der letzten Bestätigungsmail: „Erneut senden“ hält die Registrierung am Leben.
  unconfirmedRegistrations: `DELETE FROM signup_registrations
    WHERE verified_at IS NULL AND GREATEST(created_at, verification_sent_at) < $1::timestamptz - INTERVAL '30 days'`,
  // Workspace und Konto sind gelöscht, Name und Adresse stünden sonst weiter hier.
  registrationsWithoutAccount: `DELETE FROM signup_registrations s
    WHERE s.provisioning_state = 'created' AND s.workspace_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM users u WHERE LOWER(u.email) = LOWER(s.email))`,
  // Nachrichten hängen per ON DELETE CASCADE am Ticket. Wieder geöffnete Tickets haben keinen Abschluss.
  supportTickets: `DELETE FROM support_tickets
    WHERE status IN ('resolved', 'closed') AND COALESCE(resolved_at, closed_at) < $1::timestamptz - INTERVAL '12 months'`,
  // Bis dahin entscheidet die Anfrage über den Gründerpreis (services/billing.js).
  // Später eingegangene Anfragen bleiben zwölf Monate.
  betaRequests: `DELETE FROM beta_requests
    WHERE $1::timestamptz >= $2::timestamptz + INTERVAL '12 months'
      AND (created_at < $2::timestamptz + INTERVAL '12 months' OR created_at < $1::timestamptz - INTERVAL '12 months')`,
};

export async function runDataRetention({ db, env = process.env, now = new Date() } = {}) {
  if (!hostedInstance(env)) return null;
  const startsAt = hostedStart(env);
  const deleted = await withOperatorScope(async client => {
    const counts = {};
    for (const [name, sql] of Object.entries(RULES)) {
      // Ohne Startdatum läuft die Beta noch, dann bleiben alle Anfragen stehen.
      if (name === 'betaRequests' && !startsAt) { counts[name] = 0; continue; }
      const values = name === 'betaRequests' ? [now, startsAt] : sql.includes('$1') ? [now] : [];
      counts[name] = (await client.query(sql, values)).rowCount || 0;
    }
    return counts;
  }, db);
  // Nur Anzahlen, keine Namen oder Adressen.
  if (Object.values(deleted).some(Boolean)) logger.info('Daten nach Löschfrist entfernt', deleted);
  return deleted;
}
