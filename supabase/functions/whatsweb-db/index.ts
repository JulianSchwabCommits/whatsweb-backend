// Database access for the WhatsWeb Worker. Runs inside Supabase, so the service key never leaves it.
// Deployed with verify_jwt = false: callers authenticate with a shared secret (Worker secret DB_SECRET).
import { createClient } from 'npm:@supabase/supabase-js@2';

// SHA-256 of DB_SECRET. The secret is 256 random bits, so publishing its hash is safe.
const SECRET_HASH = '74cb53bc4bcb0019d953aacda8a8327d60b21d4c785725ed24820a9890b5dd75';
const TABLE = 'whatsweb_users';

const client = (key: string) =>
  createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get(key)!, { auth: { persistSession: false } });

const fail = (status: number, message: string) => Response.json({ message }, { status });

const toUser = (row: { id: string; email: string; username: string; full_name: string }) =>
  Response.json({ user: { id: row.id, email: row.email, username: row.username, fullName: row.full_name } });

async function authorized(req: Request) {
  const bytes = new TextEncoder().encode(req.headers.get('x-whatsweb-secret') ?? '');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') === SECRET_HASH;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST' || !(await authorized(req))) return fail(403, 'Forbidden');

  const { action, id, email, password, username, fullName } = await req.json();
  const admin = client('SUPABASE_SERVICE_ROLE_KEY');
  const profile = async (userId: string, missing: string) => {
    const { data, error } = await admin.from(TABLE).select('*').eq('id', userId).maybeSingle();
    if (error) return fail(500, error.message);
    return data ? toUser(data) : fail(401, missing);
  };

  if (action === 'user') return profile(id, 'User not found');

  if (action === 'login') {
    // Separate client: signing in would otherwise replace the admin client's service role.
    const { data, error } = await client('SUPABASE_ANON_KEY').auth.signInWithPassword({ email, password });
    if (error || !data.user) return fail(401, 'Invalid credentials');
    return profile(data.user.id, 'User profile not found');
  }

  if (action === 'register') {
    const taken = await admin.from(TABLE).select('id').eq('username', username).maybeSingle();
    if (taken.error) return fail(500, taken.error.message);
    if (taken.data) return fail(409, 'Username already taken');

    // Public sign-ups are off in the shared project, so accounts are created with the admin API.
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: { app: 'whatsweb' },
    });
    if (created.error) return fail(400, created.error.message);

    const { data, error } = await admin
      .from(TABLE)
      .insert({ id: created.data.user.id, email: created.data.user.email, username, full_name: fullName })
      .select()
      .single();
    if (error) {
      await admin.auth.admin.deleteUser(created.data.user.id); // do not leave an account without a profile
      return error.code === '23505'
        ? fail(409, 'User with this email or username already exists')
        : fail(500, error.message);
    }
    return toUser(data);
  }

  return fail(400, 'Unknown action');
});
