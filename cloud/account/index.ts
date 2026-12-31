// Making an account with an invite code, and setting a new password with a reset code. Everything else HQ does with the
// cloud goes through the database's own functions (cloud/schema.sql). No email is sent, so no mail server is needed.
const URL_ = Deno.env.get('SUPABASE_URL')!, KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

class Say extends Error {}
const say = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
async function ask(path: string, method: string, body?: unknown) {
  const r = await fetch(URL_ + path, { method, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) throw Object.assign(data?.code === 'P0001' ? new Say(data.message) : new Error(data?.msg || data?.message || `${r.status}`), { status: r.status, why: data?.error_code });
  return data;
}
const rpc = (name: string, args: unknown) => ask(`/rest/v1/rpc/${name}`, 'POST', args);

function password(p: unknown) {
  const s = String(p ?? '');
  if (s.length < 10) throw new Say('Use a password of at least 10 characters');
  if (new TextEncoder().encode(s).length > 72) throw new Say('Use a password of at most 72 characters');
  return s;
}

async function signUp(b: any) {
  const email = String(b.email ?? '').trim().toLowerCase(), name = String(b.name ?? '').trim().slice(0, 80), pass = password(b.password);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new Say('That email address doesn’t look right');
  if (!name) throw new Say('Give your name');
  const code = await rpc('hq_take_code', { p_code: String(b.code ?? '') });
  let made: string | null = null;
  try {
    const stray = await rpc('hq_stray_login', { p_email: email });
    if (stray) await ask(`/auth/v1/admin/users/${stray}`, 'DELETE');
    made = (await ask('/auth/v1/admin/users', 'POST', { email, password: pass, email_confirm: true })).id;
    await rpc('hq_welcome', { p_id: code, p_person: made, p_name: name, p_email: email });
  } catch (e: any) {
    // The code isn't used up by a try that failed.
    if (made) await ask(`/auth/v1/admin/users/${made}`, 'DELETE').catch(() => {});
    await rpc('hq_give_back', { p_id: code }).catch(() => {});
    if (e.why === 'email_exists') throw new Say('There is already an account with this email. Sign in, then enter the code there');
    if (e.why === 'weak_password') throw new Say('That password is too easy to guess. Pick another one');
    throw e;
  }
  return { ok: true };
}
async function reset(b: any) {
  const pass = password(b.password);
  const person = await rpc('hq_take_reset', { p_email: String(b.email ?? ''), p_code: String(b.code ?? '') });
  await ask(`/auth/v1/admin/users/${person}`, 'PUT', { password: pass });
  return { ok: true };
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return say(405, { error: 'POST only' });
  try {
    const b = await req.json().catch(() => ({}));
    if (b.do === 'signup') return say(200, await signUp(b));
    if (b.do === 'reset') return say(200, await reset(b));
    return say(400, { error: 'Nothing to do' });
  } catch (e: any) {
    if (e instanceof Say) return say(400, { error: e.message });
    console.error(e.message);
    return say(500, { error: 'Something went wrong on the server. Try again in a minute.' });
  }
});
