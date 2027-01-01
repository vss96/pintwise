import {
  getConfig,
  issueAdminToken,
  normalizePattern,
  normalizePin,
  safeEqual,
} from '../../_lib/auth.js';
import {
  clearThrottle,
  getLockSeconds,
  recordFailure,
  throttleKey,
} from '../../_lib/throttle.js';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const lockedResponse = (retryAfterSeconds) => {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return json(
    { error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` },
    429,
    { 'retry-after': String(retryAfterSeconds) }
  );
};

// Admin unlock: verify BOTH the 6-digit PIN and 3x3 pattern, then issue token.
export async function onRequestPost({ request, env }) {
  const config = getConfig(env);
  if (!config.configured) {
    return json(
      { error: 'Write access is not configured (missing AUTH_SECRET)' },
      503
    );
  }
  if (!config.adminPin || !config.adminPattern) {
    return json(
      {
        error:
          'Admin access is not configured (need ADMIN_PIN 6 digits and ADMIN_PATTERN 4-9 digits)',
      },
      503
    );
  }

  const key = throttleKey(request, 'admin');
  let retryAfter;
  try {
    retryAfter = await getLockSeconds(env, key);
  } catch (err) {
    console.error('Admin throttle read failed:', err);
    return json({ error: 'Internal server error' }, 500);
  }
  if (retryAfter > 0) return lockedResponse(retryAfter);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const pin = normalizePin(body?.pin);
  const pattern = normalizePattern(body?.pattern);
  if (!/^\d{6}$/.test(pin)) {
    return json({ error: 'Enter the 6-digit PIN' }, 400);
  }
  if (pattern.length < 4) {
    return json({ error: 'Draw at least 4 dots' }, 400);
  }

  const [pinMatches, patternMatches] = await Promise.all([
    safeEqual(pin, config.adminPin),
    safeEqual(pattern, config.adminPattern),
  ]);
  if (!pinMatches || !patternMatches) {
    try {
      const result = await recordFailure(env, key);
      if (result.locked) return lockedResponse(result.retryAfterSeconds);
    } catch (err) {
      console.error('Admin throttle write failed:', err);
      return json({ error: 'Internal server error' }, 500);
    }
    return json({ error: 'Incorrect PIN or pattern' }, 401);
  }

  try {
    await clearThrottle(env, key);
  } catch (err) {
    console.error('Admin throttle clear failed:', err);
  }
  const session = await issueAdminToken(config.secret);
  return json(session);
}
