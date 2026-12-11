import express from 'express';
import { createBillingService } from '../services/billing.js';
import { verifyStripeSignature } from '../services/stripeClient.js';
import logger from '../utils/logger.js';

/**
 * Meldungen von Stripe (SO-92): ohne Sitzung und CSRF, dafür mit Signatur über
 * den unveränderten Rohtext. Liegt deshalb vor den JSON-Parsern. Ohne
 * Abrechnung gibt es die Route nicht. Bei einem Fehler antwortet sie mit 500,
 * damit Stripe die Meldung wiederholt.
 */
export function createStripeWebhookRouter({ service = createBillingService() } = {}) {
  const router = express.Router();
  router.post('/', (req, res, next) => (service.config.enabled ? next() : res.status(404).json({ error: 'Nicht gefunden.', code: 'NOT_FOUND' })),
    express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!verifyStripeSignature(body, req.get('stripe-signature'), service.config.webhookSecret)) {
        return res.status(400).json({ error: 'Signatur ungültig.', code: 'SIGNATURE_INVALID' });
      }
      let event;
      try { event = JSON.parse(body.toString('utf8')); } catch { return res.status(400).json({ error: 'Inhalt ungültig.', code: 'PAYLOAD_INVALID' }); }
      try {
        await service.handleEvent(event);
        return res.json({ received: true });
      } catch (error) {
        logger.error('Stripe-Meldung konnte nicht verarbeitet werden', { type: event?.type, code: error.code, error: error.message });
        return res.status(500).json({ error: 'Verarbeitung fehlgeschlagen.', code: 'WEBHOOK_FAILED' });
      }
    });
  return router;
}

export default createStripeWebhookRouter();
