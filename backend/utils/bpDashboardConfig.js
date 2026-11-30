/**
 * Konfiguration des privaten BP-Dashboard-Listeners (Vertrag `bp-dashboard/v1`).
 *
 * Bewusst ohne Datenbank- oder Express-Import, damit sich die Regeln ohne
 * laufenden Stack prüfen lassen. Meldungen nennen nie einen Wert, auch keinen
 * Hash.
 *
 * Variablen:
 * - BP_DASHBOARD_PORT                 Port des Listeners (Pflicht)
 * - BP_DASHBOARD_READ_TOKEN_SHA256    SHA-256 des Leseschlüssels, 64 Hex-Zeichen (Pflicht)
 * - BP_DASHBOARD_ADMIN_TOKEN_SHA256   SHA-256 des Administrationsschlüssels (optional;
 *                                     ohne ihn gibt es keine schreibenden Endpunkte)
 * - BP_DASHBOARD_HOST                 Standard 127.0.0.1
 * - BP_DASHBOARD_ALLOW_NON_LOOPBACK   `true` erlaubt einen anderen Host. Nötig im
 *                                     Container, wenn Compose den Port nur auf
 *                                     127.0.0.1 des Servers veröffentlicht.
 */

export const BP_DASHBOARD_STANDARD_HOST = '127.0.0.1';
const HASH_PATTERN = /^[0-9a-f]{64}$/i;

function istLoopback(host) {
  const h = host.toLowerCase();
  return h === 'localhost' || h === '::1' || h === '[::1]' || /^127(\.\d{1,3}){3}$/.test(h);
}

/**
 * @returns {{ konfiguration: null | { port: number, host: string, leseHash: Buffer, adminHash: Buffer | null }, fehler: string[], hinweise: string[] }}
 */
export function leseBpDashboardKonfiguration(env = process.env) {
  const portRoh = String(env.BP_DASHBOARD_PORT || '').trim();
  const leseRoh = String(env.BP_DASHBOARD_READ_TOKEN_SHA256 || '').trim();
  const adminRoh = String(env.BP_DASHBOARD_ADMIN_TOKEN_SHA256 || '').trim();
  const host = String(env.BP_DASHBOARD_HOST || '').trim() || BP_DASHBOARD_STANDARD_HOST;
  const fehler = [];
  const hinweise = [];

  // Port und Host setzt die Compose-Datei fest. Eingeschaltet ist der
  // Listener erst, wenn ein Schlüssel-Hash dazukommt.
  if (!leseRoh && !adminRoh) return { konfiguration: null, fehler, hinweise };
  if (!portRoh || !leseRoh) {
    hinweise.push(!portRoh
      ? 'BP_DASHBOARD_PORT fehlt, der Dashboard-Listener startet nicht.'
      : 'BP_DASHBOARD_READ_TOKEN_SHA256 fehlt, der Dashboard-Listener startet nicht.');
    return { konfiguration: null, fehler, hinweise };
  }

  const port = /^\d{1,5}$/.test(portRoh) ? Number(portRoh) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fehler.push('BP_DASHBOARD_PORT muss eine Portnummer zwischen 1 und 65535 sein.');
  }
  if (Number(env.PORT) === port) {
    fehler.push('BP_DASHBOARD_PORT darf nicht der Port der öffentlichen API sein.');
  }
  if (!HASH_PATTERN.test(leseRoh)) {
    fehler.push('BP_DASHBOARD_READ_TOKEN_SHA256 muss ein SHA-256-Wert mit 64 Hex-Zeichen sein.');
  }
  if (adminRoh && !HASH_PATTERN.test(adminRoh)) {
    fehler.push('BP_DASHBOARD_ADMIN_TOKEN_SHA256 muss ein SHA-256-Wert mit 64 Hex-Zeichen sein.');
  }
  if (adminRoh && adminRoh.toLowerCase() === leseRoh.toLowerCase()) {
    fehler.push('Lese- und Administrationsschlüssel müssen verschieden sein.');
  }
  if (!istLoopback(host) && env.BP_DASHBOARD_ALLOW_NON_LOOPBACK !== 'true') {
    fehler.push('BP_DASHBOARD_HOST ist keine Loopback-Adresse. Das erfordert BP_DASHBOARD_ALLOW_NON_LOOPBACK=true.');
  }
  if (!adminRoh) {
    hinweise.push('BP_DASHBOARD_ADMIN_TOKEN_SHA256 fehlt, der Listener bietet nur lesende Endpunkte.');
  }

  if (fehler.length > 0) return { konfiguration: null, fehler, hinweise };
  return {
    konfiguration: {
      port,
      host,
      leseHash: Buffer.from(leseRoh, 'hex'),
      adminHash: adminRoh ? Buffer.from(adminRoh, 'hex') : null,
    },
    fehler,
    hinweise,
  };
}
