import { Response } from 'express';
import { z } from 'zod';
import { createClient } from '@supabase/supabase-js';
import { checkAndLockIdempotencyKey } from '../services/idempotencyService';
import { AuthenticatedRequest } from './examController';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error('FATAL: Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment variables.');
}

const supabase = createClient(supabaseUrl, supabaseKey);

// STRICT RULE: MUST validate attempt_id as UUID
const attemptIdSchema = z.string().uuid();

export const completeExam = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    // 1. Authenticate user strictly
    if (!req.user || !req.user.id) {
      res.status(401).json({ error: 'Unauthorized: Missing user authentication' });
      return;
    }
    const userId = req.user.id;
    const rawAttemptId = req.params.attempt_id;

    // 2. Validate parameters securely with Zod
    const validationResult = attemptIdSchema.safeParse(rawAttemptId);
    if (!validationResult.success) {
      res.status(400).json({
        error: 'Validation failed: Invalid attempt_id',
        details: validationResult.error.errors,
      });
      return;
    }
    const attemptId = validationResult.data;

    // 3. Idempotency Key validation
    const idempotencyKey = req.headers['idempotency-key'];
    if (!idempotencyKey || typeof idempotencyKey !== 'string') {
      res.status(400).json({ error: 'Missing or invalid idempotency-key header' });
      return;
    }

    // 4. Concurrency lock / Idempotency check 
    const isUnique = await checkAndLockIdempotencyKey(idempotencyKey, userId);
    if (!isUnique) {
      res.status(409).json({ error: 'Conflict: Duplicate request' });
      return;
    }

    // 5. Atomic RPC Execution
    const { error } = await supabase.rpc('complete_exam', {
      p_user_id: userId,
      p_attempt_id: attemptId,
    });

    if (error) {
      // 6. Handle known SQL exceptions gracefully
      if (typeof error.message === 'string') {
        if (error.message.includes('EXAM_ALREADY_COMPLETED')) {
          res.status(400).json({ error: 'EXAM_ALREADY_COMPLETED' });
          return;
        }
        if (error.message.includes('EXAM_NOT_FOUND_OR_UNAUTHORIZED')) {
          res.status(404).json({ error: 'EXAM_NOT_FOUND_OR_UNAUTHORIZED' });
          return;
        }
        if (error.message.includes('EXAM_INVALID_STATE')) {
          res.status(400).json({ error: 'EXAM_INVALID_STATE' });
          return;
        }
      }

      console.error('[completeExam] Unhandled RPC Error:', error);
      res.status(500).json({ error: 'Internal Server Error' });
      return;
    }

    // 7. Success
    res.status(200).json({ success: true, message: 'Exam successfully completed and AI evaluation jobs enqueued' });
  } catch (err) {
    console.error('[completeExam] Unexpected Error:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};
