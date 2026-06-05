import { Response } from 'express';
import { z } from 'zod';
import { saveSnapshotToRedis } from '../services/snapshotService';
import { AuthenticatedRequest } from './examController';

// STRICT RULE 1: Zod Validation
// CRIT-1 FIX: Added sectionId — required by snapshotSyncWorker to map rows to exam_attempt_sections
const snapshotSchema = z.object({
  sectionId: z.string().uuid(),
  questionId: z.string().uuid(),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  answerData: z.any(),
  clientTimestamp: z.string().datetime(), // ISO date
});

export const saveSnapshot = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    // STRICT RULE 3 (Logic): Authenticate the user
    if (!req.user || !req.user.id) {
      res.status(401).json({ error: 'Unauthorized: User is missing or invalid' });
      return;
    }

    const userId = req.user.id;
    const rawAttemptId = req.params.attempt_id;
    
    // HIGH-4 FIX: Strict UUID validation on attempt_id to prevent Redis key injection.
    // Consistent with completionController.ts which already uses z.string().uuid().
    const attemptIdResult = z.string().uuid().safeParse(rawAttemptId);
    if (!attemptIdResult.success) {
      res.status(400).json({
        error: 'Validation failed: Invalid attempt_id',
        details: attemptIdResult.error.errors,
      });
      return;
    }
    const attemptId = attemptIdResult.data;

    const payloadResult = snapshotSchema.safeParse(req.body);

    if (!payloadResult.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: payloadResult.error.errors,
      });
      return;
    }

    const { sectionId, questionId, answerData, clientTimestamp } = payloadResult.data;

    // CRIT-1 FIX: Pass sectionId through to Redis so snapshotSyncWorker can find exam_attempt_section_id
    await saveSnapshotToRedis(userId, attemptId, questionId, {
      exam_attempt_section_id: sectionId,
      questionId,
      answerData,
      clientTimestamp,
    });

    // STRICT RULE 3 (Logic): Return 202 Accepted immediately
    res.status(202).json({ success: true, message: 'Snapshot accepted' });
  } catch (err) {
    console.error(`[saveSnapshot] Unexpected Error for attempt ${req.params?.attempt_id}:`, err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};
