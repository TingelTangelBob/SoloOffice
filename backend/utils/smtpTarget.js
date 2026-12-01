// Prüft, wohin ein Workspace-SMTP verbinden darf.
//
// Im gehosteten Betrieb trägt jeder Kunde seinen Mailserver selbst ein. Ohne
// Prüfung könnte er so Dienste im internen Netz des Servers ansprechen
// (Portscan, Zugriff auf Loopback-Dienste). Deshalb gelten dort nur
// öffentliche Adressen und die üblichen Mail-Ports. Self-Hosting darf
// weiterhin einen Mailserver im eigenen Netz nutzen.
import net from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { controlPlaneClientConfiguration } from '../services/controlPlaneClient.js';
import { SmtpSettingsError } from './smtpSettings.js';

export const SMTP_PORTS = new Set([25, 465, 587, 2525]);

export function smtpTargetsRestricted(env = process.env) {
  const flag = String(env.SMTP_ALLOW_PRIVATE_TARGETS || '').trim().toLowerCase();
  if (flag === 'true') return false;
  if (flag === 'false') return true;
  return controlPlaneClientConfiguration(env).enabled;
}

const v4ToNumber = address => address.split('.').reduce((sum, part) => (sum * 256) + Number(part), 0);
const inV4 = (address, base, bits) => {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((v4ToNumber(address) & mask) >>> 0) === ((v4ToNumber(base) & mask) >>> 0);
};

const PRIVATE_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

/** true, wenn die Adresse nicht öffentlich routbar ist. */
export function isPrivateAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return PRIVATE_V4.some(([base, bits]) => inV4(address, base, bits));
  if (family === 6) {
    const lower = address.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/u);
    if (mapped) return isPrivateAddress(mapped[1]);
    return lower === '::' || lower === '::1'
      || /^f[cd]/u.test(lower) // Unique Local
      || /^fe[89ab]/u.test(lower) // Link Local
      || /^ff/u.test(lower) // Multicast
      || lower.startsWith('64:ff9b:') || lower.startsWith('2001:db8:') || lower.startsWith('100::');
  }
  return true;
}

/**
 * Wirft SmtpSettingsError, wenn das Ziel im gehosteten Betrieb nicht erlaubt
 * ist. Löst den Namen auf und prüft jede Adresse.
 */
export async function assertSmtpTarget(host, port, { env = process.env, lookup = dnsLookup } = {}) {
  if (!smtpTargetsRestricted(env)) return;
  const portNumber = Number(port);
  if (!SMTP_PORTS.has(portNumber)) {
    throw new SmtpSettingsError('Als SMTP-Port sind 25, 465, 587 oder 2525 erlaubt.');
  }
  const name = String(host || '').trim().replace(/^\[|\]$/gu, '');
  if (!name) throw new SmtpSettingsError('Bitte einen SMTP-Server angeben.');
  if (/^localhost$/iu.test(name) || name.toLowerCase().endsWith('.localhost') || name.toLowerCase().endsWith('.internal')) {
    throw new SmtpSettingsError('Der SMTP-Server muss eine öffentliche Adresse haben.');
  }
  let addresses;
  try {
    addresses = net.isIP(name) ? [{ address: name }] : await lookup(name, { all: true, verbatim: true });
  } catch {
    throw new SmtpSettingsError('Der SMTP-Server konnte nicht aufgelöst werden. Bitte den Namen prüfen.');
  }
  if (!addresses.length || addresses.some(entry => isPrivateAddress(entry.address))) {
    throw new SmtpSettingsError('Der SMTP-Server muss eine öffentliche Adresse haben.');
  }
}
