import redis from '../lib/redis';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error('FATAL: Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment variables.');
}

const supabase = createClient(supabaseUrl, supabaseKey);

const BATCH_SIZE = 50;

interface FormattedSnapshot {
  exam_attempt_section_id: string;
  question_id: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  answer_data: any;
  client_timestamp: string;
}

const processSingleSnapshot = async (originalKey: string) => {
  const processingKey = `${originalKey}:processing`;

  try {
    await redis.rename(originalKey, processingKey);
  } catch (err) {
    // Key might not exist anymore or was already picked up, skip to next.
    return;
  }

  let insertSuccess = false;

  try {
    const hashData = await redis.hgetall(processingKey);
    const formattedData: FormattedSnapshot[] = [];

    for (const [questionId, jsonStr] of Object.entries(hashData)) {
      try {
        const parsed = JSON.parse(jsonStr);

        // CRIT-2: Strict validation for exam_attempt_section_id. DO NOT fallback.
        if (!parsed || !parsed.exam_attempt_section_id) {
          throw new Error('Missing exam_attempt_section_id in payload');
        }

        formattedData.push({
          exam_attempt_section_id: parsed.exam_attempt_section_id,
          question_id: parsed.question_id || parsed.questionId || questionId,
          answer_data: parsed.answer_data || parsed.answerData,
          client_timestamp: parsed.client_timestamp || parsed.clientTimestamp,
        });
      } catch (e: any) {
        // WARN-3 & CRIT-2: Silent Parse Failure / FK Mismatch -> move raw data to corrupted list
        console.error(`[SnapshotSyncWorker] Data validation/parse failed for question ${questionId} in key ${processingKey}:`, e.message);
        await redis.lpush('exam_snapshot_corrupted', jsonStr);
      }
    }

    if (formattedData.length > 0) {
      try {
        const { error } = await supabase.from('exam_snapshots').insert(formattedData);
        if (error) {
          throw error; // Trigger the catch block for DB failures
        }
        insertSuccess = true;
      } catch (dbError) {
        // CRIT-1 & WARN-4: On DB failure, rename to a dedicated DLQ key instead of originalKey
        console.error(`[SnapshotSyncWorker] Supabase insert failed for ${processingKey}. Moving to DLQ...`, dbError);
        const dlqKey = `exam_snapshot_failed:${originalKey}:${Date.now()}`;
        
        try {
          await redis.rename(processingKey, dlqKey);
        } catch (renameErr) {
          console.error(`[SnapshotSyncWorker] CRITICAL: Failed to rename to DLQ key ${dlqKey}`, renameErr);
        }
        // Early return ensures we skip the decoupled delete
        return;
      }
    } else {
      // Nothing valid to insert (all corrupted or empty hash array). 
      // Consider it a success to clean up the processing key.
      insertSuccess = true;
    }

  } catch (error) {
    console.error(`[SnapshotSyncWorker] Unexpected error processing key ${processingKey}:`, error);
  }

  // CRIT-3: Duplicate Insert Loop Prevention
  // Decoupled DEL execution separated from the Supabase network try/catch block
  if (insertSuccess) {
    try {
      await redis.del(processingKey);
    } catch (delError) {
      // If we got here, data IS in the DB. We failed to notify Redis. 
      // An alert gives the Ops team time to fix it instead of blindly doing a rollback that causes duplicates.
      console.error(`[SnapshotSyncWorker] URGENT ALERT: Failed to DEL processing key ${processingKey} after successful DB sync. POTENTIAL DUPLICATE ON NEXT RUN!`, delError);
    }
  }
};

const processSnapshots = async () => {
  // WARN-5: Distributed Lock via Redis instead of an in-memory boolean
  const lock = await redis.set('sync_worker_lock', 'locked', 'EX', 30, 'NX');
  if (lock !== 'OK') {
    return;
  }

  try {
    let cursor = '0';
    // WARN-1: Deduplicate using a Set
    const keysFound = new Set<string>();

    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'exam_snapshot:*', 'COUNT', 100);
      cursor = nextCursor;

      for (const key of keys) {
        if (!key.endsWith(':processing') && !key.includes('exam_snapshot_failed:')) {
          keysFound.add(key);
        }
      }
    } while (cursor !== '0');

    const uniqueKeys = Array.from(keysFound);

    // WARN-2: Process in parallel batches of 50
    for (let i = 0; i < uniqueKeys.length; i += BATCH_SIZE) {
      const batch = uniqueKeys.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map((key) => processSingleSnapshot(key)));
    }

  } catch (globalError) {
    console.error('[SnapshotSyncWorker] Global error during sync cycle:', globalError);
  } finally {
    try {
      await redis.del('sync_worker_lock');
    } catch (e) {
      console.error('[SnapshotSyncWorker] Error releasing distributed lock:', e);
    }
  }
};

export const startSnapshotSyncWorker = () => {
  console.log('[SnapshotSyncWorker] Starting defensively architected snapshot sync worker (interval: 15s)...');
  
  processSnapshots().catch(console.error);

  setInterval(() => {
    processSnapshots().catch(console.error);
  }, 15000);
};
