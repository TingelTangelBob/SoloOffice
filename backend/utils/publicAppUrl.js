/**
 * Öffentliche Adresse der Fachapp für Links in Mails, ohne abschließenden
 * Schrägstrich. Reihenfolge: APP_BASE_URL, erster Eintrag aus CORS_ORIGIN,
 * sonst der übergebene Ersatz (z. B. aus der Anfrage). Leer, wenn nichts passt.
 */
export function publicAppBaseUrl(env = process.env, fallback = '') {
  const configured = String(env.APP_BASE_URL || env.CORS_ORIGIN?.split(',')[0] || fallback || '').trim();
  return configured.replace(/\/+$/, '');
}
