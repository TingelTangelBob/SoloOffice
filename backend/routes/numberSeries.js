import express from 'express';
import { deleteNumberSeries, listNumberSeries, saveNumberSeries } from '../services/numberSeries.js';
import { reply } from '../utils/routeReply.js';

const router = express.Router();
router.get('/', reply(() => listNumberSeries()));
router.post('/', reply(req => saveNumberSeries(req.body), 201));
router.put('/:id', reply(req => saveNumberSeries(req.body, req.params.id)));
router.delete('/:id', reply(req => deleteNumberSeries(req.params.id), 204));
export default router;
