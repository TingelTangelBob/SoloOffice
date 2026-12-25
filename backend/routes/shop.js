import express from 'express';
import { requireExtension } from '../middleware/extensions.js';
import {
  createConnection, deleteConnection, listConnections, renewKey, saveShopSecret, setPaused, updateConnection,
} from '../services/shopConnections.js';
import { kickMails, sendAgain } from '../services/shopMail.js';
import { creditRest, dismiss, invoiceNow, listOrders, reopen } from '../services/shopOrders.js';
import { MailGuardError } from '../utils/mailGuard.js';
import { invoiceError } from '../utils/invoicePolicy.js';
import { reply } from '../utils/routeReply.js';

const router = express.Router();
router.use(requireExtension('shop'));

router.get('/connections', reply(() => listConnections()));
router.post('/connections', reply(req => createConnection(req.body), 201));
router.put('/connections/:id', reply(req => updateConnection(req.params.id, req.body)));
router.delete('/connections/:id', reply(req => deleteConnection(req.params.id), 204));
router.post('/connections/:id/key', reply(req => renewKey(req.params.id)));
router.put('/connections/:id/secret', reply(req => saveShopSecret(req.params.id, req.body?.secret)));
router.put('/connections/:id/paused', reply(req => setPaused(req.params.id, req.body?.paused === true)));

router.get('/orders', reply(req => listOrders(req.query)));
router.post('/orders/:id/invoice', reply(async req => {
  const order = await invoiceNow(req.params.id, req.body);
  kickMails(req.auth.workspaceId);
  return order;
}));
router.post('/orders/:id/dismiss', reply(req => dismiss(req.params.id)));
router.post('/orders/:id/reopen', reply(req => reopen(req.params.id)));
router.post('/orders/:id/credit', reply(async req => {
  const order = await creditRest(req.params.id, req.body);
  kickMails(req.auth.workspaceId);
  return order;
}));
router.post('/orders/:id/mail', reply(req => mail(() => sendAgain(req.params.id, { refundId: req.body?.refundId || null }))));

async function mail(work) {
  try { return await work(); } catch (error) {
    if (error instanceof MailGuardError) throw invoiceError(error.message, error.status);
    throw error;
  }
}

export default router;
