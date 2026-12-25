import express from 'express';
import { requireExtension } from '../middleware/extensions.js';
import {
  cancelSessions, contributionPreview, courseOverview, deleteEnrollment, deleteExtraSession, deleteGroup, listSessions, releaseCharge,
  removeParticipant, runContributions, saveEnrollment, saveGroup, saveParticipant, saveSession,
} from '../services/courses.js';
import { reply } from '../utils/routeReply.js';

const router = express.Router();
router.use(requireExtension('courses'));

router.get('/', reply(() => courseOverview()));

router.post('/groups', reply(req => saveGroup(req.body), 201));
router.put('/groups/:id', reply(req => saveGroup(req.body, req.params.id)));
router.delete('/groups/:id', reply(req => deleteGroup(req.params.id), 204));

router.post('/participants', reply(req => saveParticipant(req.body), 201));
router.put('/participants/:id', reply(req => saveParticipant(req.body, req.params.id)));
router.delete('/participants/:id', reply(req => removeParticipant(req.params.id)));

router.post('/enrollments', reply(req => saveEnrollment(req.body), 201));
router.put('/enrollments/:id', reply(req => saveEnrollment(req.body, req.params.id)));
router.delete('/enrollments/:id', reply(req => deleteEnrollment(req.params.id), 204));

router.get('/sessions', reply(req => listSessions({ groupId: req.query.groupId || null, from: req.query.from, to: req.query.to })));
router.post('/groups/:id/cancel-sessions', reply(req => cancelSessions(req.params.id, req.body)));
router.put('/groups/:id/sessions/:date', reply(req => saveSession(req.params.id, req.params.date, req.body)));
router.delete('/groups/:id/sessions/:date', reply(req => deleteExtraSession(req.params.id, req.params.date), 204));

router.get('/contributions', reply(async req => {
  const { period, creditorId, lines } = await contributionPreview(req.query.period);
  return { period, creditorId, lines };
}));
router.post('/contributions', reply(req => runContributions(req.body), 201));
router.post('/charges/:id/release', reply(req => releaseCharge(req.params.id), 204));

export default router;
