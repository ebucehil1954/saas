import redis from '../lib/redis';

export const checkAndLockIdempotencyKey = async (key: string, userId: string): Promise<boolean> => {
  // STRICT RULE 4: Key format idempotency:${userId}:${key}
  const formattedKey = `idempotency:${userId}:${key}`;

  try {
    // STRICT RULE 3: Use SET with NX and EX (86400 seconds / 24 hours)
    const result = await redis.set(formattedKey, 'locked', 'EX', 86400, 'NX');

    // STRICT RULE 5: Return true if acquired ('OK'), false if it already exists (null)
    return result === 'OK';
  } catch (error) {
    // STRICT RULE 5: Log and throw exception on Redis drop to fail closed
    console.error(`[IdempotencyService] Redis error acquiring lock for ${formattedKey}:`, error);
    throw new Error('Idempotency lock check failed due to internal error');
  }
};
