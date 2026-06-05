import Redis from 'ioredis';

/**
 * Redis Singleton Client
 *
 * HIGH-2 FIX: All modules now share a single ioredis connection instead of
 * each creating their own `new Redis()`. This reduces connection count from
 * 4+ per Node.js process to exactly 1, making connection monitoring and
 * pool management possible across multi-instance pods.
 *
 * FAIL CLOSED: Missing REDIS_URL kills the process immediately on startup.
 */
const redisUrl = process.env.REDIS_URL;

if (!redisUrl) {
  throw new Error('FATAL: Missing REDIS_URL in environment variables.');
}

const redis = new Redis(redisUrl);

// Log connection events for operational visibility
redis.on('connect', () => {
  console.log('[Redis] Connected to Redis server.');
});

redis.on('error', (err) => {
  console.error('[Redis] Connection error:', err);
});

export default redis;
