import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware';
import { snapshotRateLimiter } from '../middleware/rateLimiter';
import { startExam } from '../controllers/examController';
import { saveSnapshot } from '../controllers/snapshotController';
import { completeExam } from '../controllers/completionController';

const router = Router();

// CRIT-4 FIX: All routes are protected by JWT authentication middleware
// POST /api/exams/start
router.post('/start', authMiddleware, startExam);

// POST /api/exams/attempts/:attempt_id/snapshots
// MEDIUM-1 FIX: Rate limited to 120 req/min per user to prevent Redis memory exhaustion
router.post('/attempts/:attempt_id/snapshots', authMiddleware, snapshotRateLimiter, saveSnapshot);

// POST /api/exams/attempts/:attempt_id/complete
router.post('/attempts/:attempt_id/complete', authMiddleware, completeExam);

export default router;
