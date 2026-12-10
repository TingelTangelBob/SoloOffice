import { createHmac, timingSafeEqual } from 'node:crypto';

/** Schmaler Stripe-Zugriff ohne SDK (übernommen aus der Control Plane). */

// Fest, damit ein Wechsel der Kontoversion im Stripe-Dashboard keine Feldnamen verschiebt.
export const STRIPE_API_VERSION = '2024-06-20';
const TIMEOUT_MS = 15_000;

export class StripeError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'StripeError';
    this.code = code;
    this.stripeStatus = status;
  }
}

function encodeValue(value, prefix, output) {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) value.forEach((entry, index) => encodeValue(entry, `${prefix}[${index}]`, output));
  else if (typeof value === 'object') Object.entries(value).forEach(([key, entry]) => encodeValue(entry, `${prefix}[${key}]`, output));
  else output.push(`${encodeURIComponent(prefix)}=${encodeURIComponent(String(value))}`);
}

export function encodeForm(params = {}) {
  const output = [];
  Object.entries(params).forEach(([key, value]) => encodeValue(value, key, output));
  return output.join('&');
}

export function createStripeClient({ secretKey, apiBase = 'https://api.stripe.com', fetchImpl = globalThis.fetch }) {
  const request = async (method, path, params, idempotencyKey) => {
    const form = encodeForm(params);
    const isGet = method === 'GET';
    let response;
    let payload;
    try {
      response = await fetchImpl(`${apiBase}/v1${path}${isGet && form ? `?${form}` : ''}`, {
        method,
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Stripe-Version': STRIPE_API_VERSION,
          ...(isGet ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' }),
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: isGet ? undefined : form,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      payload = await response.json();
    } catch {
      throw new StripeError('STRIPE_UNREACHABLE', null, 'Stripe ist nicht erreichbar.');
    }
    if (!response.ok) throw new StripeError(payload?.error?.code || 'STRIPE_REQUEST_FAILED', response.status, payload?.error?.message || 'Stripe-Anfrage fehlgeschlagen.');
    return payload;
  };
  return {
    get: (path, params) => request('GET', path, params),
    post: (path, params, idempotencyKey) => request('POST', path, params, idempotencyKey),
  };
}

/** Prüft `Stripe-Signature`; während eines Schlüsselwechsels gelten mehrere `v1`-Einträge. */
export function verifyStripeSignature(payload, signature, secret, { toleranceSeconds = 300, now = Date.now() } = {}) {
  if (!secret || !signature) return false;
  const pairs = String(signature).split(',').map(part => part.trim().split('='));
  const timestamp = Number(pairs.find(([key]) => key === 't')?.[1]);
  if (!Number.isFinite(timestamp) || Math.abs(now / 1000 - timestamp) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(payload).digest();
  return pairs.filter(([key, value]) => key === 'v1' && /^[0-9a-f]{64}$/i.test(value || ''))
    .some(([, value]) => timingSafeEqual(expected, Buffer.from(value, 'hex')));
}
