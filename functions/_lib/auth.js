/**
 * Shared auth helpers for Pintwise Pages Functions.
 *
 * Two write roles:
 *  - contributor: unlocked with today's random daily phrase; may add entries.
 *  - admin: unlocked with BOTH a 6-digit PIN and a 3x3 dot pattern;
 *           may add, mark paid, delete, and view today's phrase to share.
 *
 * Secrets live in Pages env (wrangler pages secret put):
 *  - AUTH_SECRET:   HMAC key for signing session tokens and picking phrases
 *  - ADMIN_PIN:     exactly 6 digits, e.g. "159632"
 *  - ADMIN_PATTERN: 4+ digits 1-9, non-consecutive repeats allowed,
 *                   e.g. "15951" or "1-5-9-5-1"
 *
 * Reads stay public. Tokens are stateless HMAC-signed payloads.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const PHRASE_ADJECTIVES = [
  'amber', 'barley', 'bitter', 'brisk', 'cloudy', 'copper', 'crisp', 'dusky',
  'foamy', 'frosty', 'golden', 'hearty', 'honeyed', 'hoppy', 'malty', 'mellow',
  'merry', 'misty', 'nutty', 'oaky', 'peaty', 'plummy', 'roasty', 'ruby',
  'smoky', 'spiced', 'stout', 'sunny', 'toasty', 'velvety', 'wild', 'zesty',
];

export const PHRASE_NOUNS = [
  'badger', 'barrel', 'beaver', 'bramble', 'brewery', 'cactus', 'cobble', 'comet',
  'cricket', 'ember', 'falcon', 'fern', 'ferret', 'fox', 'goose', 'harbor',
  'heron', 'kettle', 'lantern', 'lark', 'maple', 'otter', 'pebble', 'pint',
  'puffin', 'raven', 'robin', 'sparrow', 'tavern', 'thistle', 'willow', 'wren',
];

const DAY_MS = 24 * 60 * 60 * 1000;
const ADMIN_TOKEN_TTL_MS = DAY_MS;

function b64url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(text) {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(
    text.length + ((4 - (text.length % 4)) % 4),
    '='
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(data))
  );
}

export async function safeEqual(a, b) {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(String(a))),
    crypto.subtle.digest('SHA-256', encoder.encode(String(b))),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export function getConfig(env) {
  const secret = typeof env?.AUTH_SECRET === 'string' ? env.AUTH_SECRET.trim() : '';
  const pin = normalizePin(env?.ADMIN_PIN);
  const pattern = normalizePattern(env?.ADMIN_PATTERN);
  const validPattern =
    /^[1-9]{4,}$/.test(pattern) && !/(\d)\1/.test(pattern);
  return {
    configured: secret.length > 0,
    secret,
    adminPin: /^\d{6}$/.test(pin) ? pin : '',
    adminPattern: validPattern ? pattern : '',
  };
}

export function normalizePin(input) {
  return String(input ?? '').replace(/\D/g, '');
}

export function normalizePattern(input) {
  const raw = Array.isArray(input) ? input.join('') : String(input ?? '');
  return raw.replace(/\D/g, '');
}

export function normalizePhrase(input) {
  return String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
}

export function normalizeClientId(input) {
  const value = String(input ?? '').trim();
  return /^[A-Za-z0-9_-]{16,64}$/.test(value) ? value : '';
}

export function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export async function getDailyPhrase(secret, date = new Date()) {
  const digest = await hmac(secret, `pintwise-daily-phrase:${utcDay(date)}`);
  const adjective = PHRASE_ADJECTIVES[digest[0] % PHRASE_ADJECTIVES.length];
  const noun =
    PHRASE_NOUNS[((digest[1] << 8) | digest[2]) % PHRASE_NOUNS.length];
  return `${adjective}-${noun}`;
}

export function endOfUtcDay(date = new Date()) {
  const now = date.getTime();
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1
  ) || now;
}

export async function signToken(secret, payload) {
  const body = b64url(encoder.encode(JSON.stringify(payload)));
  const signature = b64url(await hmac(secret, body));
  return `${body}.${signature}`;
}

export async function verifyToken(secret, token) {
  if (!secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, signature] = parts;
  const expected = b64url(await hmac(secret, body));
  if (!(await safeEqual(signature, expected))) return null;
  try {
    const payload = JSON.parse(decoder.decode(fromB64url(body)));
    if (typeof payload.exp !== 'number' || payload.exp <= Date.now()) {
      return null;
    }
    if (payload.role !== 'contributor' && payload.role !== 'admin') {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Verify the request carries a valid bearer token with one of the allowed
 * roles. Returns { ok: true, role } or { ok: false, status, error }.
 */
export async function authenticate(request, env, allowedRoles) {
  const config = getConfig(env);
  if (!config.configured) {
    return {
      ok: false,
      status: 503,
      error: 'Write access is not configured (missing AUTH_SECRET)',
    };
  }
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, status: 401, error: 'Unlock required' };
  }
  const payload = await verifyToken(config.secret, match[1].trim());
  if (!payload) {
    return { ok: false, status: 401, error: 'Invalid or expired token' };
  }
  if (!allowedRoles.includes(payload.role)) {
    return { ok: false, status: 403, error: 'Admin unlock required' };
  }
  return { ok: true, role: payload.role, cid: payload.cid };
}

// Like authenticate(), but for public reads: returns the verified payload or
// null when no/invalid token is supplied.
export async function getOptionalAuth(request, env) {
  const config = getConfig(env);
  if (!config.configured) return null;
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  return verifyToken(config.secret, match[1].trim());
}

export async function issueContributorToken(secret, clientId, date = new Date()) {
  const now = date.getTime();
  const exp = endOfUtcDay(date) > now ? endOfUtcDay(date) : now + 60_000;
  const token = await signToken(secret, { role: 'contributor', exp, cid: clientId });
  return { token, role: 'contributor', expiresAt: new Date(exp).toISOString() };
}

export async function issueAdminToken(secret, date = new Date()) {
  const exp = date.getTime() + ADMIN_TOKEN_TTL_MS;
  const token = await signToken(secret, { role: 'admin', exp });
  return { token, role: 'admin', expiresAt: new Date(exp).toISOString() };
}
