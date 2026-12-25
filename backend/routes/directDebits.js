import express from 'express';
import { hasPermission } from '../middleware/auth.js';
import { requireExtension } from '../middleware/extensions.js';
import { batchFile, cancelBatch, confirmBatch, createBatch, createMandate, directDebitOverview, returnItem, revokeMandate, saveCreditorId } from '../services/directDebits.js';
import { reply } from '../utils/routeReply.js';

/**
 * Was bei der Bank schon läuft, muss sich immer abschließen lassen, auch wenn die
 * Erweiterung nicht mehr gebucht ist. Dieser Router steht deshalb vor dem Schutz.
 */
export const settlementRouter = express.Router();
settlementRouter.post('/mandates/:id/revoke', reply(req => revokeMandate(req.params.id), 204));
settlementRouter.post('/batches/:id/confirm', reply(req => confirmBatch(req.params.id, req.body)));
settlementRouter.post('/batches/:id/cancel', reply(req => cancelBatch(req.params.id), 204));
settlementRouter.post('/items/:id/return', reply(req => returnItem(req.params.id, req.body)));

const router = express.Router();
router.use(requireExtension('courses'));

router.get('/', reply(() => directDebitOverview()));
router.put('/creditor-id', (req, res, next) => hasPermission(req.auth, 'workspace.settings') ? next()
  : res.status(403).json({ error: 'Nur Administratoren dürfen die Gläubiger-ID ändern.', code: 'FORBIDDEN' }),
reply(req => saveCreditorId(req.body?.creditorId), 204));
router.post('/mandates', reply(req => createMandate(req.body), 201));
router.post('/batches', reply(req => createBatch(req.body), 201));
// Die Datei enthält vollständige IBANs und ist deshalb nicht für reine Leserechte.
router.get('/batches/:id/file', (req, res, next) => hasPermission(req.auth, 'data.write') ? next()
  : res.status(403).json({ error: 'Dafür fehlt die Berechtigung.', code: 'FORBIDDEN' }),
reply(req => batchFile(req.params.id)));

export default router;
