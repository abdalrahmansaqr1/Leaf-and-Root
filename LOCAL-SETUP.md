# Windows local update

Use Git, Node 22, PowerShell and Docker Desktop with Linux containers. Start in your fork checkout. Check each step and stop on errors.

## Protect existing work

```powershell
git status --short --branch
git remote -v
git branch "backup/pre-media-$(Get-Date -Format yyyyMMdd-HHmmss)"
# Only for a dirty tree after checking untracked files for secrets
git stash push --include-untracked -m "Before media update"
git stash list
git fetch origin
git switch development
git merge --ff-only origin/development
```

Check origin is abdalrahmansaqr1/Leaf-and-Root. Stop on divergence. Keep ignored .env files backed up privately. The backup branch protects commits. Stash protects edits. While GitHub publication is pending, download leaf-media.bundle into Downloads and also run

```powershell
$bundle = "$HOME\Downloads\leaf-media.bundle"
git bundle verify $bundle
git fetch $bundle refs/heads/development
git merge --ff-only FETCH_HEAD
git log -3 --oneline
Test-Path server\src\media\media.controller.ts
```

If you created a stash, inspect `git stash list` and use `git stash apply 'stash@{0}'` only if that entry is yours. Resolve conflicts and keep the stash until verified.

## Install, migrate and run NestJS

```powershell
npm install -g pnpm@10.34.3
pnpm install --frozen-lockfile
if (!(Test-Path server\.env)) { Copy-Item server\.env.example server\.env }
docker compose up -d --wait postgres
docker compose ps
$env:NODE_ENV = 'development'
$env:DATABASE_URL = 'postgresql://leaf_and_root:leaf_and_root_local@127.0.0.1:5434/leaf_and_root?schema=public'
$env:TEST_DATABASE_URL = 'postgresql://leaf_and_root:leaf_and_root_local@127.0.0.1:5434/leaf_and_root_test'
$env:MEDIA_DRIVER = 'local'
$env:MEDIA_DIR = Join-Path $env:LOCALAPPDATA 'LeafRoot\media'
$env:API_PORT = '3001'
$env:PORT = '3001'
if (([uri]$env:DATABASE_URL).Host -ne '127.0.0.1' -or ([uri]$env:DATABASE_URL).Port -ne 5434) { throw 'Expected local Docker' }
pnpm -C server db:deploy
pnpm -C server prisma:generate
pnpm dev:api
```

Repeat the environment block for each new test or API shell. Process variables override dotenv. Never substitute Neon. Keep MEDIA_DIR outside the checkout.

## Run Vite from another shell at the repository root

```powershell
$env:PORT = '8443'
$env:API_PROXY_TARGET = 'http://127.0.0.1:3001'
pnpm dev
```

Open http://localhost:8443. Register a synthetic account. Add a plant in `/#/account?tab=plants`. Choose Upload photo, preview a PNG and confirm. Repeat at `/#/plant-care-ai`. Reload after restarting the API. Check that the image GETs return image/webp. For admin testing only, replace the example email below with your own local disposable account.

```powershell
'UPDATE "User" SET role=''ADMIN'' WHERE email=''your-local-test@example.com'';' | docker compose exec -T postgres psql -U leaf_and_root -d leaf_and_root
```

Refresh, save a product in `/#/admin?tab=products`, add photos and set primary. Verify `/#/marketplace`, then deactivate and check the shop image disappears. See [HTTP examples](server/docs/media.md).

## Tests and troubleshooting

Stop the API with Ctrl+C before rebuilding on Windows. Use the first shell with the local variables above.

```powershell
pnpm check
pnpm -C server test:e2e
pnpm -C server exec prisma migrate status
pnpm -C server exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
node server/scripts/media-inventory.mjs
```

- P1001 — check Docker and port 5434. Keep existing volumes. Use `docker compose stop postgres` when done.
- 401 — sign in again. Use the Vite URL for cookie writes. 404 on every route usually means an older API.
- 413/422 — check the format and dimensions. 409 — check gallery size and budget. 429 — wait for the rate window.
- 503 — check directory permissions and environment. Preserve the original directory when changing paths. Inventory requires the folder to exist.
- Missing sharp bindings — install on Windows with optional dependencies enabled. Never copy Linux node_modules.
