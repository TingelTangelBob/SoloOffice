import { createHash, timingSafeEqual } from 'node:crypto';

const BEARER_PATTERN = /^Bearer[ \t]+(\S{1,512})$/i;

/**
 * Bearer-Prüfung für den BP-Dashboard-Listener.
 *
 * Die Fachapp kennt nur den SHA-256-Hash des Schlüssels. Der gesendete
 * Schlüssel wird gehasht und zeitkonstant verglichen. Auch ohne Header wird
 * gehasht, damit die Laufzeit nichts verrät. Jeder Fehlschlag antwortet gleich.
 */
export function bpDashboardTokenAuth(erwarteterHash) {
  if (!Buffer.isBuffer(erwarteterHash) || erwarteterHash.length !== 32) {
    throw new Error('Der Token-Hash muss ein SHA-256-Wert (32 Bytes) sein.');
  }
  return (req, res, next) => {
    const header = req.headers.authorization;
    const treffer = typeof header === 'string' ? BEARER_PATTERN.exec(header.trim()) : null;
    const kandidat = createHash('sha256').update(treffer ? treffer[1] : '', 'utf8').digest();
    const gleich = timingSafeEqual(kandidat, erwarteterHash);
    if (!treffer || !gleich) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return res.status(401).json({ error: 'unauthorized' });
    }
    return next();
  };
}
