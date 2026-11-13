import { RedisClient } from "bun";
import { readSecret } from "@terminus/db";

/**
 * Redis, for what several API processes must share: live chat events (`RedisRealtime`) and sign-in rate limits
 * (`redisRateLimit`). Optional: without `REDIS_URL` (or `REDIS_URL_FILE`) one API process is all there is, and both
 * stay in memory. `REDIS_PASSWORD` (or `_FILE`) overrides the password in the URL, like `DATABASE_PASSWORD`.
 */
export function redisUrlFromEnv() {
  const url = readSecret("REDIS_URL");
  if (!url) return undefined;
  const password = readSecret("REDIS_PASSWORD");
  if (!password) return url;
  const u = new URL(url);
  u.password = encodeURIComponent(password);
  return u.toString();
}

/** A client for `REDIS_URL`, or undefined when it is not set. */
export function redisFromEnv() {
  const url = redisUrlFromEnv();
  return url ? new RedisClient(url) : undefined;
}

// Counts one request in a fixed window; a request over the limit is not counted. Returns the count, or minus the
// milliseconds left in the window when the limit is reached.
const CONSUME = `
local n = tonumber(redis.call('GET', KEYS[1]) or '0')
if n >= tonumber(ARGV[1]) then
  local ttl = redis.call('PTTL', KEYS[1])
  if ttl > 0 then return -ttl end
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return -tonumber(ARGV[2])
end
n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return n`;

/**
 * Better Auth's rate-limit storage on Redis, so every API process counts against the same limit (in memory, each
 * process would allow the full limit). Check and increment are one atomic script.
 */
export function redisRateLimit(redis: RedisClient, prefix = "terminus:ratelimit:") {
  return {
    async consume(key: string, rule: { window: number; max: number }) {
      const windowMs = Math.max(1, Math.round(rule.window * 1000));
      const n = Number(await redis.send("EVAL", [CONSUME, "1", prefix + key, String(rule.max), String(windowMs)]));
      return n > 0 ? { allowed: true, retryAfter: null } : { allowed: false, retryAfter: Math.ceil(-n / 1000) };
    },
  };
}
