# Deploying Leaf & Root at zero cost

**Demo status on 2026-12-01 (Cairo).** The React frontend and the Dockerized NestJS API are deployed on
Vercel Hobby. PostgreSQL 17 runs in a dedicated Leaf & Root project on Neon Free. All 10 Prisma
migrations applied, and the public demo passed all 37 smoke checks using synthetic data.

- [Demo frontend](https://leaf-and-root-web-demo.vercel.app/)
- [Health through the frontend rewrite](https://leaf-and-root-web-demo.vercel.app/api/v1/health)
- [Direct API health](https://leaf-and-root-api-demo.vercel.app/api/v1/health)
- [Upstream source commit](https://github.com/yasminekamel219-maker/Leaf-and-Root/commit/1f2b2e3e69874f3ead024c595aed793d51fb2d19)

The demo projects were deployed with the Vercel CLI from the merged source. The API deploy uses a copy of
`server/Dockerfile` at the deploy root as `Dockerfile.vercel`, with the same repository-root build context.
It uses the Container Runtime in Frankfurt, `PORT=3001`, `NODE_ENV=production`, `SWAGGER_ENABLED=false`,
`DATABASE_POOL_MAX=5`, `TRUST_PROXY=0` and the exact demo frontend origin in `CORS_ALLOWED_ORIGINS`.
`DATABASE_URL` is a Vercel production secret and points to the dedicated Neon pooler with certificate
verification. The React deploy uses `vercel.json.example` with the verified API host as the destination
for `/api/:path*`. A Git push does not automatically redeploy either demo project.

The [original frontend](https://leaf-and-root-kohl.vercel.app/) serves its existing deployment.
The Render and Northflank accounts requested card verification before creating a service. The Render
configuration remains documented below for environments where its billing requirements are acceptable.

Hard rule for this project: **$0 per month, no credit card, no paid plan, no usage-based overage.** Stay on
the free plans below and re-check their current limits on each provider's pricing page before launch
(free-plan terms change).

## 1. Architecture

The diagram below shows the Render configuration. The published demo uses Vercel Container Runtime for the API.

```
Browser ──HTTPS──▶ Vercel Hobby (React/Vite static build)        https://<app>.vercel.app
                     │  rewrite /api/* (same origin for the browser)
                     ▼
                   Render Free web service (Docker, NestJS API)   https://<service>.onrender.com
                     │  TLS (sslmode=require)
                     ▼
                   Neon Free PostgreSQL (pooled connection for the app, direct one for migrations)
```

Why this shape:

- **Same-origin API calls.** The browser only ever talks to the Vercel domain; Vercel forwards `/api/*` to
  Render. The session cookie is `HttpOnly`, `SameSite=Lax`, `Secure` in production, and **host-only** (no
  `Domain`), so the browser stores it for the Vercel domain. No third-party cookies, no tokens in browser
  storage. Verified locally by `server/src/deployment-routing.e2e-spec.ts` (register → me → logout through a
  Host-rewriting proxy; CSRF still blocks cross-site writes).
- **The Vite dev proxy does not exist in production.** `vite.config.ts`'s `/api` proxy only runs in `vite dev`;
  the static build needs the Vercel rewrite above.
- **No paid add-ons.** No Redis, queues, object storage or email provider are used. Login, register and password-change
  counters live in PostgreSQL (`RateLimitBucket`), so they hold across instances; the general per-minute limit stays in memory.

Free-plan behaviour to expect (verify current terms):

| Provider | Expect |
|---|---|
| Vercel Hobby | [Free for personal, non-commercial use](https://vercel.com/docs/plans/hobby). When usage is exhausted, features generally pause until the limit resets. |
| Render Free web service | [750 free instance hours per month per workspace](https://render.com/docs/free). Sleeps after 15 minutes of inactivity. Without a payment method, bandwidth exhaustion suspends services and build-minute exhaustion pauses builds. |
| Neon Free | [100 CU-hours/month and 1 GB storage per project](https://neon.com/blog/neon-free-plan-1-gb-per-project). Use Free with no card or paid add-ons. Compute can suspend when idle. |
| Render Free PostgreSQL | **Do not use** for project data (temporary) |
| Railway | Not used: its free allowance is a small monthly credit, not unlimited free hosting |

Measured locally: the production container used about 77 MiB of memory after the full smoke test. Password
hashing (scrypt) needs about 64 MiB per concurrent hash; the image sets `UV_THREADPOOL_SIZE=2`, capping that at
about 128 MiB.

## 2. Files in this repository

| File | Purpose |
|---|---|
| `server/Dockerfile` | Production image; build from the repo root: `docker build -f server/Dockerfile -t leaf-and-root-api .` |
| `.dockerignore` | Keeps `.env*`, `.git`, `node_modules`, frontend sources and local state out of the image |
| `render.yaml` | Optional Render Blueprint pinned to `plan: free`; secrets are dashboard-only (`sync: false`) |
| `vercel.json.example` | Copy to `vercel.json` and replace the placeholder host with **your** Render service URL |
| `server/scripts/smoke.mjs` | Post-deploy smoke test with synthetic data |

`vercel.json` is intentionally not committed: a guessed host name could point at someone else's service and
send users' passwords and cookies there.

## 3. Environment variables (Render)

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` (Secure cookie, Swagger off, TLS required for a remote DB) |
| `DATABASE_URL` | Neon **pooled** URL (host contains `-pooler`) ending in `?sslmode=require`. The app refuses to start in production with a remote database without `sslmode=require`/`verify-full`. If you see an error about `channel_binding`, remove that parameter |
| `CORS_ALLOWED_ORIGINS` | Your Vercel origin, e.g. `https://leaf-and-root.vercel.app` (exact origin, no path). Needed because the rewrite changes `Host`: browsers that omit `Sec-Fetch-Site` are then judged by `Origin`, and listed origins are trusted for CSRF |
| `TRUST_PROXY` | Number of proxy hops in front of the API. Leave `0` until measured (see §7). With `0`, everyone shares one IP for rate limiting, so login limits apply to all users together |
| `CLIENT_IP_HEADER` | On Vercel set `x-vercel-forwarded-for`: Vercel overwrites it with the caller IP, so clients cannot spoof it, and it wins over `TRUST_PROXY` for rate limiting. Leave unset on Render. Never name a header clients can send unchanged |
| `DATABASE_POOL_MAX` | `5` (small, free-tier friendly) |
| `PORT` | Set automatically by Render; the app listens on it |
| `LOG_LEVEL` | `info` |
| `SESSION_TTL_DAYS`, `AUTH_RATE_LIMIT_IP`, `AUTH_RATE_LIMIT_ACCOUNT`, `SWAGGER_ENABLED` | Optional; defaults in `server/README.md` |

Never commit real values. `.env*` files are git-ignored and excluded from the Docker build context.

## 4. Step by step

1. **Neon** (free, no card): create a dedicated demo project and database on PostgreSQL 17. Confirm the
   database is empty before applying migrations. Copy two connection strings: the **pooled** one
   (app) and the **direct** one (migrations). Both must include `sslmode=require`.
2. **Migrate** from your own computer, against the **direct** URL — this is the only schema step; the app never
   migrates on boot and `prisma migrate dev` must never run against this database:
   ```powershell
   $env:MIGRATION_DATABASE_URL = "<Neon DIRECT owner url>?sslmode=require"; pnpm --dir server db:deploy
   ```
   Then remove the variable from your shell (`Remove-Item Env:MIGRATION_DATABASE_URL`). Prisma uses
   `MIGRATION_DATABASE_URL` when it is set (it wins over `server/.env`, whose own value points at the local
   database), and `DATABASE_URL` otherwise.
3. **Render** (free, no card): New → Web Service → connect the GitHub repo → Runtime **Docker**, Dockerfile
   path `server/Dockerfile`, build context `.` (repo root), instance type **Free**, health check path
   `/api/v1/health`. Add the variables from §3. (Or apply `render.yaml` as a Blueprint.)
4. Open `https://<service>.onrender.com/api/v1/health` → `{"data":{"status":"ok","database":"up"}}`.
5. **Vercel** (Hobby): import the same repo, framework **Vite**, root directory = repository root. Before the
   first deploy, copy `vercel.json.example` to `vercel.json`, put your Render host in `destination`, commit it.
6. Set Render's `CORS_ALLOWED_ORIGINS` to the final Vercel origin and redeploy the API.
7. **Synthetic demo admin:** register using the dedicated demo database, then promote that exact account in the Neon SQL editor
   (`UPDATE "User" SET role = 'ADMIN' WHERE email = '<your email>';`). There is no API for this by design.
8. **Verify** (§6).

HTTPS: both `*.vercel.app` and `*.onrender.com` serve HTTPS with platform certificates at no cost. A custom
domain is optional and would cost money; it is not needed.

## 5. Updating and rolling back

- **New version without schema changes:** push, then trigger a deploy on Render (auto-deploy is off in
  `render.yaml`) and redeploy Vercel if the frontend changed.
- **With a migration:** (1) back up (create a Neon **branch** of the database — instant and free — or
  `pg_dump "<direct url>" > backup.sql`); (2) run `db:deploy` with the direct owner URL in `MIGRATION_DATABASE_URL` (§4 step 2); (3) deploy the API.
  Migrations here are additive; deploy the API only after they succeed.
  **Exception, `20261204010000_rls_fail_closed`:** deploy the API **first**, then migrate. Older API builds
  rely on "no context = RLS off" and would be refused (guards, admin and auth routes) once it is applied;
  the new build sets an explicit context and works with the database before and after the migration.
  Rolling the API back past this commit therefore needs the database restored too.
- **Rollback:** redeploy the previous commit on Render. Prisma migrations are forward-only: if a migration
  must be undone, restore the database from the Neon branch or the dump (never "reset" the database).

## 6. Deployment verification

```powershell
$env:BASE_URL = "https://<app>.vercel.app"; node server/scripts/smoke.mjs
```

Use a throwaway environment or accept that it creates demo users, a plant, a post and (with
`ADMIN_EMAIL`/`ADMIN_PASSWORD`) a demo category, product and order. Also check in a real browser: sign up,
reload (session persists), log out; and that `https://<service>.onrender.com/api/docs` is **not** served
(Swagger is off in production).

## 7. Database roles and row-level security

Migrations run as the database **owner**. The API must connect as a separate LOGIN role that is only a member
of `leaf_root_runtime` (created by migration `20261203030000_runtime_role_and_rls`): DML on application tables,
read+insert on `AuditLog`, nothing on `_prisma_migrations`, no DDL. Row-level security on the per-user tables
is enforced for every authenticated request, and it **fails closed**: a query without an explicit context
(`app.rls = 'on'` for a user request, `'system'` for trusted paths via `PrismaService.runAsSystem`) sees no
private rows and cannot write. Any new script or background job must use `runAsSystem` deliberately. On Neon, create the role with SQL as the owner (not the
console's "admin" option, which joins `neon_superuser` and bypasses RLS):

```sql
CREATE ROLE leaf_root_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '<generated>';
GRANT leaf_root_runtime TO leaf_root_app;
```

Put that role's **pooled** URL in the API's `DATABASE_URL`; keep the owner URL only for `prisma migrate deploy`
(as `MIGRATION_DATABASE_URL`, §4 step 2). The API checks its own role at startup
([`server/src/prisma/runtime-role.ts`](server/src/prisma/runtime-role.ts)): with `NODE_ENV=production` it
**refuses to start** if the role is a superuser, has `BYPASSRLS`, is a member of a role that has either (such as
Neon's `neon_superuser`), or owns the application tables; in other environments it logs a warning. Before
deploying a build with this check, confirm the production role (read-only, as the owner):

```sql
SELECT r.rolname, r.rolsuper, r.rolbypassrls,
       EXISTS (SELECT 1 FROM pg_roles b WHERE b.oid <> r.oid AND (b.rolsuper OR b.rolbypassrls)
               AND pg_has_role(r.oid, b.oid, 'MEMBER')) AS inherits_bypass,
       EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tableowner = r.rolname) AS owns_tables
FROM pg_roles r WHERE r.rolname = 'leaf_root_app';   -- every column after rolname must be false
```
The demo API has used `leaf_root_app` since 2026-12-01.

## 8. Measuring `TRUST_PROXY`

Keep `TRUST_PROXY=0` until the actual trusted proxy chain is confirmed for both the Render URL and the Vercel
rewrite. With `0`, requests can share the same IP rate-limit bucket. After confirming the proxy chain, verify
IP isolation with two networks, such as Wi-Fi and a phone hotspot, before changing the setting.

## 8. Common problems

| Symptom | Likely cause |
|---|---|
| App exits at boot: `Database role "…" is a superuser / has BYPASSRLS / … owns application tables` | `DATABASE_URL` uses the owner or a Neon console "admin" role; switch it to the `leaf_root_app` runtime role (§7) |
| App exits at boot: `Invalid environment configuration … DATABASE_URL` | Missing `sslmode=require` on a remote production URL, or not a `postgresql://` URL |
| First request takes a long time | Render free instance waking up and/or Neon compute resuming |
| `403` on every POST from the website | `CORS_ALLOWED_ORIGINS` is not exactly the Vercel origin (scheme + host, no slash) |
| Logged in but the next request is `401` | Calling `*.onrender.com` directly from the browser instead of the same-origin `/api` rewrite, so the cookie belongs to another site |
| `429` for everyone after a few logins | `TRUST_PROXY` left at `0` behind proxies (all users share one IP) |
| Prisma error about prepared statements or migrations hanging | Migrations run with the pooled URL; use the **direct** URL for `db:deploy` |
| Upload failure | See the media release gate below. AI and chatbot remain unavailable. |

## Media release gate

The existing demo uses Vercel and Neon. Older Render instructions above are historical for this deployment. The connected Vercel team did not expose either demo by name. No environment changes or live migrations were made.

1. Connect the Vercel account/team owning leaf-and-root-api-demo and leaf-and-root-web-demo with project, production deployment, environment and storage access. Confirm both aliases and current deployment SHAs. Check the Hobby terms and remaining shared usage in that account. Stop if a card, trial, upgrade or paid overage is required.
2. In Storage create a dedicated **private** Blob store on Hobby close to the API region. Connect only the API project to it, production scope. Confirm the injected BLOB_READ_WRITE_TOKEN and set MEDIA_DRIVER=blob. Never place them in VITE_* or Flutter. Keep previews and tests separate. Verify the API uses the runtime role, TLS, secure cookies, existing trusted origins and proxy settings. Vercel functions have a [4.5 MB payload limit](https://vercel.com/docs/functions/limitations). The API accepts 3 MiB per file.
3. Back up the intended Neon database and confirm the migration ledger through 20261203040000_rls_all_tables. From a protected release shell with the **direct owner** URL scoped to the migration process, inspect pnpm -C server exec prisma migrate status. Review any unexpected pending migration and stop on drift. Run pnpm -C server db:deploy once only after validating the target and release. Verify Media and MediaBudget have forced RLS, the budget row exists, runtime is neither superuser nor BYPASSRLS, and application queries work under leaf_root_runtime. Keep owner credentials out of Vercel runtime.
4. Deploy the tested commit to the API first. Verify the actual SHA via deployment metadata, health and a synthetic upload, download, denial to another account and deletion. Confirm private Blob access. Deploy the web project at the same SHA with same-origin /api/* forwarded to the API before the SPA fallback. Check /#/marketplace, /#/admin?tab=products, /#/account?tab=plants and /#/plant-care-ai on mobile after reload. If release checks fail, restore previous deployment aliases and retain the additive schema and objects.

### Provider decision

- [Vercel Blob Hobby](https://vercel.com/docs/vercel-blob/usage-and-pricing) advertises 1 GB-month, 10,000 simple operations, 2,000 advanced operations and 10 GB transfer. Access stops at limits without additional charges. This is the implemented candidate, conditional on actual eligibility and no-card activation.
- [Cloudinary](https://cloudinary.com/pricing) advertises no card on Free with shared credits across storage, transfer and transformations. Authenticated delivery and credit accounting would require separate integration.
- [Supabase](https://supabase.com/pricing) lists 1 GB file storage on Free. A separate project, private bucket and service credentials would be required. Neither alternative was activated or verified for this account.

Application caps are five images per gallery and 800,000,000 normalized bytes or 1,500 successful uploads cumulatively across the database. Deletes do not refund counters. These conservative caps do not track transfer, failed writes, provider retries or other projects. Monitor all provider meters. Do not reset counters automatically.

### Retention and recovery

Keys are unique and private. Removing or replacing an image or deleting a product revokes access by removing metadata. Soft-deleting a plant retains its rows for restore. Aborted writes and old versions may leave private objects. There is no automated purge. With matching database and dedicated storage credentials run node server/scripts/media-inventory.mjs from the root. It lists unreferenced objects older than seven days and counts missing objects without deleting anything. Protect output. Before manual cleanup pause writes, confirm the store belongs only to this database, recheck references including deleted plants and backups, and obtain retention clearance. A missing object requires restoring the matching storage backup.
