import { Request, Response } from 'express';
import { z } from 'zod';
import { createClient } from '@supabase/supabase-js';
import { checkAndLockIdempotencyKey } from '../services/idempotencyService';

// CRIT-3 & CRIT-4: Strict Database Connection
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error('FATAL: Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment variables.');
}

const supabase = createClient(supabaseUrl, supabaseKey);

// CRIT-2: Auth Bypass & Typing
export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
  };
}

const startExamSchema = z.object({
  templateId: z.string().uuid(),
});

export const startExam = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    // CRIT-2: Strict Authentication Check
    if (!req.user || !req.user.id) {
      res.status(401).json({ error: 'Unauthorized: User is missing or invalid' });
      return;
    }

    const userId = req.user.id;

    const idempotencyKey = req.headers['idempotency-key'];
    if (!idempotencyKey || typeof idempotencyKey !== 'string') {
      res.status(400).json({ error: 'Missing or invalid idempotency-key header' });
      return;
    }

    // CRIT-1: Idempotency Enforcement
    const isUnique = await checkAndLockIdempotencyKey(idempotencyKey, userId);
    if (!isUnique) {
      res.status(409).json({ error: 'Conflict: Duplicate request' });
      return;
    }

    const payloadResult = startExamSchema.safeParse(req.body);
    if (!payloadResult.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: payloadResult.error.errors,
      });
      return;
    }

    const { templateId } = payloadResult.data;

    const { data, error } = await supabase.rpc('start_exam', {
      p_user_id: userId,
      p_exam_template_id: templateId,
    });

    if (error) {
      // WARN-2 & WARN-3: Safe Error Handling
      if (typeof error.message === 'string') {
        if (error.message.includes('USER_HAS_ACTIVE_EXAM')) {
          res.status(409).json({ error: 'USER_HAS_ACTIVE_EXAM' });
          return;
        }
        if (error.message.includes('INSUFFICIENT_CREDITS')) {
          res.status(402).json({ error: 'INSUFFICIENT_CREDITS' });
          return;
        }
      }

      console.error('[startExam] Unhandled RPC Error:', error);
      res.status(500).json({ error: 'Internal Server Error' });
      return;
    }

    // WARN-6: REST Semantics
    res.status(201).json({ success: true, data });
  } catch (err) {
    console.error('[startExam] Unexpected Error:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};
