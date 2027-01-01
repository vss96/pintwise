/**
 * D1-backed per-IP throttle for auth unlock endpoints.
 *
 * After MAX_ATTEMPTS failed guesses inside WINDOW_MS the key is locked for
 * LOCKOUT_MS. Stored in D1 so bounds hold across Pages Function instances.
 */

export const MAX_ATTEMPTS = 10;
export const WINDOW_MS = 15 * 60 * 1000;
export const LOCKOUT_MS = 15 * 60 * 1000;

export function clientIp(request) {
  const cf = request.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return 'unknown';
}

export function throttleKey(request, scope) {
  return `${scope}:${clientIp(request)}`;
}

// Returns remaining lock seconds if the key is currently locked, else 0.
export async function getLockSeconds(env, key, now = Date.now()) {
  const row = await env.DB.prepare(
    'SELECT locked_until FROM auth_throttle WHERE key = ?'
  )
    .bind(key)
    .first();
  if (!row || row.locked_until <= now) return 0;
  return Math.ceil((row.locked_until - now) / 1000);
}

export async function clearThrottle(env, key) {
  await env.DB.prepare('DELETE FROM auth_throttle WHERE key = ?')
    .bind(key)
    .run();
}

// Records a failed attempt. Returns { locked, retryAfterSeconds }.
export async function recordFailure(env, key, now = Date.now()) {
  const row = await env.DB.prepare(
    'SELECT failures, window_start, locked_until FROM auth_throttle WHERE key = ?'
  )
    .bind(key)
    .first();

  let failures = 1;
  let windowStart = now;
  if (row && now - row.window_start < WINDOW_MS && row.locked_until <= now) {
    failures = row.failures + 1;
    windowStart = row.window_start;
  }

  let lockedUntil = 0;
  if (failures >= MAX_ATTEMPTS) {
    lockedUntil = now + LOCKOUT_MS;
    failures = 0;
    windowStart = now;
  }

  await env.DB.prepare(
    `INSERT INTO auth_throttle (key, failures, window_start, locked_until)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       failures = excluded.failures,
       window_start = excluded.window_start,
       locked_until = excluded.locked_until`
  )
    .bind(key, failures, windowStart, lockedUntil)
    .run();

  if (lockedUntil > now) {
    return { locked: true, retryAfterSeconds: Math.ceil(LOCKOUT_MS / 1000) };
  }
  return { locked: false, retryAfterSeconds: 0 };
}
