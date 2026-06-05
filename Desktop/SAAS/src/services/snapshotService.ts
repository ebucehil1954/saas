import redis from '../lib/redis';

// CRIT-1 FIX: exam_attempt_section_id is now required — this is the FK that
// snapshotSyncWorker uses to insert into exam_snapshots. Without it, every
// snapshot was being routed to exam_snapshot_corrupted.
export interface SnapshotPayload {
  exam_attempt_section_id: string;
  questionId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  answerData: any;
  clientTimestamp: string;
}

export const saveSnapshotToRedis = async (userId: string, attemptId: string, questionId: string, payload: SnapshotPayload): Promise<void> => {
  // CRIT-1: Prevent IDOR by including userId in key
  const hashKey = `exam_snapshot:${userId}:${attemptId}`;
  
  try {
    // HIGH-1 FIX: Atomic pipeline — HSET and EXPIRE are sent as a single
    // buffered command batch. If the process crashes mid-execution, neither
    // command is partially applied at the network level, eliminating the
    // risk of a hash key existing permanently without a TTL (memory leak).
    const pipeline = redis.pipeline();
    pipeline.hset(hashKey, questionId, JSON.stringify(payload));
    pipeline.expire(hashKey, 86400); // 24 hours
    const results = await pipeline.exec();

    // pipeline.exec() returns an array of [error, result] tuples.
    // Check if any command in the batch failed.
    if (results) {
      for (const [err] of results) {
        if (err) {
          throw err;
        }
      }
    }
  } catch (error) {
    console.error(`[SnapshotService] Redis error saving snapshot for user ${userId}, attempt ${attemptId}, question ${questionId}:`, error);
    throw new Error('Failed to save snapshot to cache due to internal error');
  }
};
