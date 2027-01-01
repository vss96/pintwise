import {
  authenticate,
  getConfig,
  getDailyPhrase,
  issueContributorToken,
  normalizeClientId,
  normalizePhrase,
  safeEqual,
  utcDay,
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

// Admin only: reveal today's phrase so it can be shared with contributors.
export async function onRequestGet({ request, env }) {
  const auth = await authenticate(request, env, ['admin']);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const config = getConfig(env);
  const phrase = await getDailyPhrase(config.secret);
  return json({ date: utcDay(), phrase });
}

// Anyone with today's phrase unlocks contributor rights for the rest of the day.
export async function onRequestPost({ request, env }) {
  const config = getConfig(env);
  if (!config.configured) {
    return json(
      { error: 'Write access is not configured (missing AUTH_SECRET)' },
      503
    );
  }

  const key = throttleKey(request, 'phrase');
  let retryAfter;
  try {
    retryAfter = await getLockSeconds(env, key);
  } catch (err) {
    console.error('Phrase throttle read failed:', err);
    return json({ error: 'Internal server error' }, 500);
  }
  if (retryAfter > 0) return lockedResponse(retryAfter);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  const submitted = normalizePhrase(body?.phrase);
  if (!submitted) return json({ error: 'Enter a phrase' }, 400);
  const clientId = normalizeClientId(body?.clientId);
  if (!clientId) return json({ error: 'Missing client id' }, 400);

  const expected = await getDailyPhrase(config.secret);
  const matches = await safeEqual(submitted, expected);
  if (!matches) {
    try {
      const result = await recordFailure(env, key);
      if (result.locked) return lockedResponse(result.retryAfterSeconds);
    } catch (err) {
      console.error('Phrase throttle write failed:', err);
      return json({ error: 'Internal server error' }, 500);
    }
    return json({ error: 'Incorrect phrase' }, 401);
  }

  try {
    await clearThrottle(env, key);
  } catch (err) {
    console.error('Phrase throttle clear failed:', err);
  }
  const session = await issueContributorToken(config.secret, clientId);
  return json(session);
}
