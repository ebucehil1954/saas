import redis from '../lib/redis';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// CRIT-2 FIX: FAIL CLOSED — The Ironclad Standard §2 is explicit:
// "throw new Error immediately on startup. Do not run in a degraded state."
if (!supabaseUrl || !supabaseKey) {
  throw new Error('FATAL: Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment variables.');
}

const supabase = createClient(supabaseUrl, supabaseKey);

// Local fallback if Redis fails or isn't available
let isReapingLocal = false;

const runExamReaper = async () => {
  let hasRedisLock = false;

  // 1. Try Distributed Redis Lock
  try {
    const lock = await redis.set('exam_reaper_worker_lock', 'locked', 'EX', 55, 'NX');
    if (lock !== 'OK') {
      return; // Another instance is currently reaping
    }
    hasRedisLock = true;
  } catch (e) {
    console.warn('[ExamReaperWorker] Redis lock failed, falling back to local boolean flag', e);
  }

  // 2. Fallback to Local Boolean Lock
  if (!hasRedisLock) {
    if (isReapingLocal) {
      return; 
    }
    isReapingLocal = true;
  }

  try {
    // 3. Call the Reaper RPC
    const { data: reapedCount, error } = await supabase.rpc('reap_expired_exams');

    if (error) {
      console.error('[ExamReaperWorker] Database error during reaping:', error);
      return;
    }

    // 4. Log specifically when swept
    if (typeof reapedCount === 'number' && reapedCount > 0) {
      console.log(`[ExamReaperWorker] Reaper swept ${reapedCount} expired exams.`);
    }

  } catch (error) {
    console.error('[ExamReaperWorker] Unexpected error in reaper:', error);
  } finally {
    // 5. Release Locks
    if (hasRedisLock) {
      try {
        await redis.del('exam_reaper_worker_lock');
      } catch (e) {
        console.error('[ExamReaperWorker] Error releasing distributed lock:', e);
      }
    } else {
      isReapingLocal = false;
    }
  }
};

export const startExamReaperWorker = () => {
  console.log('[ExamReaperWorker] Starting exam reaper worker (interval: 1m)...');

  // Trigger on startup
  runExamReaper().catch(console.error);

  // Trigger every 1 minute
  setInterval(() => {
    runExamReaper().catch(console.error);
  }, 60 * 1000);
};
