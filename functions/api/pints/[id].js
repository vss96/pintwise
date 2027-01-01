import { authenticate } from '../../_lib/auth.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export async function onRequestPatch({ request, params, env }) {
  const auth = await authenticate(request, env, ['admin']);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const id = Number(params.id);
  if (!id) return json({ error: 'Invalid id' }, 400);
  try {
    const { meta } = await env.DB.prepare(
      "UPDATE pint_entries SET status = 'paid', date_paid = ? WHERE id = ?"
    )
      .bind(new Date().toISOString(), id)
      .run();
    if (meta.changes === 0) return json({ error: 'Not found' }, 404);
    return json({ success: true });
  } catch (err) {
    console.error('PATCH /api/pints/:id failed:', err);
    return json({ error: 'Internal server error' }, 500);
  }
}

export async function onRequestDelete({ request, params, env }) {
  const auth = await authenticate(request, env, ['contributor', 'admin']);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const id = Number(params.id);
  if (!id) return json({ error: 'Invalid id' }, 400);
  try {
    if (auth.role === 'admin') {
      const { meta } = await env.DB.prepare(
        'DELETE FROM pint_entries WHERE id = ?'
      )
        .bind(id)
        .run();
      if (meta.changes === 0) return json({ error: 'Not found' }, 404);
      return json({ success: true });
    }

    const row = await env.DB.prepare(
      'SELECT created_by FROM pint_entries WHERE id = ?'
    )
      .bind(id)
      .first();
    if (!row) return json({ error: 'Not found' }, 404);
    if (!auth.cid || row.created_by !== auth.cid) {
      return json({ error: 'You can only delete entries you added' }, 403);
    }
    const { meta } = await env.DB.prepare(
      'DELETE FROM pint_entries WHERE id = ? AND created_by = ?'
    )
      .bind(id, auth.cid)
      .run();
    if (meta.changes === 0) {
      return json({ error: 'You can only delete entries you added' }, 403);
    }
    return json({ success: true });
  } catch (err) {
    console.error('DELETE /api/pints/:id failed:', err);
    return json({ error: 'Internal server error' }, 500);
  }
}
