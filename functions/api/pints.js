import { authenticate } from '../_lib/auth.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const MAX_NAME_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 300;
const MAX_AMOUNT = 1000;

export async function onRequestGet({ request, env }) {
  const status = new URL(request.url).searchParams.get('status');
  try {
    const stmt = status
      ? env.DB.prepare(
          'SELECT * FROM pint_entries WHERE status = ? ORDER BY date_created DESC'
        ).bind(status)
      : env.DB.prepare('SELECT * FROM pint_entries ORDER BY date_created DESC');
    const { results } = await stmt.all();
    return json(results);
  } catch (err) {
    console.error('GET /api/pints failed:', err);
    return json({ error: 'Internal server error' }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  const auth = await authenticate(request, env, ['contributor', 'admin']);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  const debtor = (body.debtor || '').trim();
  const creditor = (body.creditor || '').trim();
  const description = (body.description || '').trim();
  const amount = Number(body.amount);

  if (!debtor || !creditor) {
    return json({ error: 'debtor and creditor are required' }, 400);
  }
  if (debtor.toLowerCase() === creditor.toLowerCase()) {
    return json({ error: 'debtor and creditor must be different people' }, 400);
  }
  if (debtor.length > MAX_NAME_LENGTH || creditor.length > MAX_NAME_LENGTH) {
    return json({ error: `Names must be at most ${MAX_NAME_LENGTH} characters` }, 400);
  }
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return json(
      { error: `Description must be at most ${MAX_DESCRIPTION_LENGTH} characters` },
      400
    );
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    return json(
      { error: `Amount must be a positive number up to ${MAX_AMOUNT}` },
      400
    );
  }

  try {
    const { meta } = await env.DB.prepare(
      'INSERT INTO pint_entries (debtor, creditor, description, amount, date_created, status) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(debtor, creditor, description, amount, new Date().toISOString(), 'pending')
      .run();
    return json({ id: meta.last_row_id }, 201);
  } catch (err) {
    console.error('POST /api/pints failed:', err);
    return json({ error: 'Internal server error' }, 500);
  }
}
