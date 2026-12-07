# WhatsWeb backend
Cloudflare Worker + one Durable Object (rooms and direct messages over WebSocket). Accounts live in the shared
Supabase project (`whatsweb_users`), reached through the `whatsweb-db` Edge Function.

The Worker has no public URL: the [frontend](https://github.com/JulianSchwabCommits/whatsweb-frontend)'s Pages project
forwards `/api/*` to it through a service binding.

| Route | |
|---|---|
| `GET /api/` | health |
| `POST /api/auth/register`, `/login`, `/refresh`, `/logout`; `GET /api/auth/me` | accounts |
| `GET /api/ws` | chat; subprotocols `whatsweb, <access token>`; JSON frames `{ event, data }` |

## Configuration
- `wrangler.jsonc`: `DB_URL`, `JWT_EXPIRATION`
- Worker secrets: `JWT_SECRET` (32+ characters), `DB_SECRET`. For local runs put both in `.dev.vars`.
- `DB_SECRET` is checked against `SECRET_HASH` in `supabase/functions/whatsweb-db`. To rotate: `openssl rand -hex 32`,
  put its `sha256sum` into the function, redeploy it, then `npx wrangler secret put DB_SECRET`.

## Commands
```bash
npm ci
npm test && npm run typecheck
npm run dev        # http://localhost:8787
npm run deploy
BASE_URL=https://whatsweb-6a5.pages.dev npm run test:e2e   # creates wwtest-* accounts, delete them afterwards
```
The Edge Function is deployed with `supabase functions deploy whatsweb-db --no-verify-jwt`.
