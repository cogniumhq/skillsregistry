# @skillsregistry/local

Self-hostable SkillsRegistry node — a private skill discovery API
you run inside your own network. Consumer of the six `@skillsregistry/*` SDK
packages. Builds from source (Node 22 + Postgres 16 + Ollama) — which is what
`docker compose up` does, and the supported path today.

> **On the prebuilt image.** CI publishes
> `ghcr.io/cogniumhq/skillsregistry-local` — versioned tags and a mutable
> `latest` tag, multi-arch for
> linux/amd64 and linux/arm64, public and pullable without a token.
>
> It is **not standalone**: it needs Postgres with pgvector and an embedder,
> which is what the compose file below wires up. `docker run` on the image
> alone starts and then fails on a missing `DATABASE_URL`. The Quickstart
> builds from source; to run the published image instead, point your own
> compose at it.

**What you get on `docker compose up`:**

- `POST /v1/skills`, `GET /v1/skills/:id`, `GET /v1/search?q=…` — a private
  skill index over your own manifests
- `POST /mcp` — MCP server exposing five read-only tools (`search_skills`,
  `get_skill`, `list_leaderboard`, `get_trust_breakdown`,
  `resolve_composition`) plus discovery at `/mcp.json`
- `http://localhost:3000/admin/` — web dashboard for health, budget, indexed
  skills, hosted publishing, and MCP wiring. With Docker Compose, the app sees
  the Docker bridge address, so enter `ADMIN_TOKEN` when prompted.
- Optional connected mode (leaderboard proxy and skill-lookup fallback). Hosted
  publishing and trust scoring are not usable from the local node yet; see
  [Connected](#connected).

Air-gap is the default runtime posture: the node makes no upstream API calls
unless you set `MOTHERSHIP_URL`. A fresh Docker Compose install still downloads
container images and the Ollama embedding model.

## Quickstart

Prerequisites: [Docker Desktop](https://docs.docker.com/get-docker/) (or
Docker Engine + Docker Compose plugin), `curl`, `jq`, `git`.

```bash
git clone https://github.com/cogniumhq/skillsregistry.git
cd skillsregistry/apps/local

# Copy env template and set a random ADMIN_TOKEN — this bearer token gates
# the /v1/admin/* + /v1/migrate/* endpoints for over-network callers.
# (Direct loopback callers skip the bearer check. Docker Compose callers
# cross a bridge and must enter this token in the admin UI.)
cp .env.example .env
# Edit .env: change ADMIN_TOKEN=change-me-to-a-long-random-value
# On macOS: openssl rand -hex 32 | tr -d '\n' | pbcopy
# On Linux: openssl rand -hex 32

# First boot pulls Postgres, Ollama, and the nomic-embed-text embedding model.
docker compose up -d

# Watch the app come up — done when you see "server listening on :3000".
docker compose logs -f app
```

**Verify the node is alive:**

```bash
# 1. Health probe — status:ok means the database is reachable.
curl -s http://localhost:3000/v1/health | jq
# → { "status": "ok", "dbReachable": true, "upstreamConfigured": false, ... }

# 2. Publish a skill manifest.
curl -s -X POST http://localhost:3000/v1/skills \
  -H 'content-type: application/json' \
  -d '{
    "manifest": {
      "name": "example-skill",
      "slug": "example-skill",
      "version": "1.0.0",
      "source": "local",
      "execution_layer": "node",
      "description": "A trivial skill for smoke-testing the search path."
    }
  }' | jq
# → { "id": "…uuid…", "slug": "example-skill", ... }

# 3. Search for it. First query is slow (~3s) as Ollama warms;
# subsequent queries are sub-second.
curl -s 'http://localhost:3000/v1/search?q=example&limit=5' | jq
# → { "skills": [ { "slug": "example-skill", "score": ..., ... } ], ... }

# 4. MCP tools/list — same tools your agent will see.
curl -s -X POST http://localhost:3000/mcp \
  -H 'content-type: application/json' \
  -H 'x-tenant-id: local' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | jq
# → { "jsonrpc":"2.0","id":1,"result": { "tools": [ 5 tools ] } }

# 5. Open the admin UI and enter ADMIN_TOKEN when prompted by the
#    Docker Compose deployment.
open http://localhost:3000/admin/  # macOS
# xdg-open http://localhost:3000/admin/  # Linux
```

Or run the packaged smoke test — five assertions in ~5s:

```bash
pnpm --filter @skillsregistry/local smoke:airgap
# ✓ /v1/health   (status: ok, air-gap posture)
# ✓ /v1/search   (skills[] present)
# ✓ /mcp         (5 tools advertised)
# ✓ /v1/skills   (POST → 201 with .id)
# ✓ /v1/trust/score → 503 upstream_not_configured (air-gap correctness)
```

## Modes: air-gap vs connected

### Air-gap (default)

Nothing leaves your network. Best for private-corpus deploys.

Leave `MOTHERSHIP_URL` / `MOTHERSHIP_API_KEY` / `TENANT_ID` unset in `.env`.
Behaviour:

- `POST /v1/skills`, `GET /v1/skills/:id`, `GET /v1/search` — local only,
  local Postgres only, no upstream calls
- `POST /mcp` — five read-only tools advertised; search and skill lookup use
  the local index, while leaderboard and composition results are unavailable
  without their respective data sources
- `POST /v1/trust/score` — `503 upstream_not_configured` (no local scoring
  engine; trust scoring always goes through the mothership)
- `GET /v1/leaderboards/:kind` — `503 upstream_not_configured`
- `POST /v1/migrate/publish` — `503 upstream_not_configured`

### Connected

> **Status: partial.** Connected mode is wired on the local-node side, but
> most of its upstream calls target routes the hosted registry does not
> implement yet. Read this section before pointing a node at the hosted
> service.

**Publishing to the hosted registry is operator-only today.** The hosted
registry exposes two origins:

- `api.skillsregistry.net` — the public host. It is **read-only by design**:
  every write (including publish) returns `404`.
- the registry's `workers.dev` origin — the only origin that serves writes.
  It accepts a write when the request carries
  `Authorization: Bearer <write key>`, where the key is issued by the
  SkillsRegistry operators, or a D2 Ed25519 publisher signature. Hosted
  publisher-key registration is not open to the public yet.

There is no self-serve signup, tenant dashboard, or `sk_live_…` key. Self-serve
publisher identity is planned but not available. If you need write access,
contact [Cognium Labs](mailto:hello@cognium.net); the operators provide the
write key and the write-enabled origin URL together.

Even with an operator key, the local node's publish, trust, budget, and sync
calls do **not** work against the hosted registry today. The upstream client
calls `POST /v1/publish`, `POST /v1/trust/score`, `GET /v1/tenant/budget`, and
`GET /v1/sync/trust-scores`, and the hosted registry implements none of them
(its publish route is `POST /v1/skills`). In particular,
**`POST /v1/migrate/publish` fails against the hosted registry** — the row's
`mothership_publish_status` does not reach `published`. Keep skills local
until the client and the hosted API are aligned.

If you still want to wire the node up (for example, to use the leaderboard
proxy), set all three values in `.env`. The local node refuses to boot if only
some of them are set:

```bash
# .env
MOTHERSHIP_URL=<write-enabled origin from the operators>  # api.skillsregistry.net is read-only
MOTHERSHIP_API_KEY=<operator-issued write key>            # sent as Authorization: Bearer
TENANT_ID=<tenant id agreed with the operators>           # sent as X-Tenant-Id; not a credential
```

`docker compose up -d --force-recreate app` to pick up the new env. What
happens against the hosted registry today:

- `GET /v1/leaderboards/:kind` — proxied to the hosted `GET
  /v1/leaderboards/:kind`, which exists
- `GET /v1/skills/:id` — local first; on a local miss, falls back to the
  hosted `GET /v1/skills/:id`, which exists
- `POST /v1/trust/score` — **fails**: the node calls `POST /v1/trust/score`
  upstream, which the hosted registry does not implement
- `GET /v1/admin/budget` — **no real snapshot**: the hourly poll calls
  `GET /v1/tenant/budget`, which the hosted registry does not implement
- `POST /v1/migrate/publish?skill_id=<uuid>` — **fails**: the node calls
  `POST /v1/publish` upstream, which does not exist (see above)
- `GET /v1/search` — continues to search the local index; upstream search
  fallback is not implemented.

`TENANT_ID` is a scoping hint, not an identity. The hosted registry ignores
`X-Tenant-Id` on `api.skillsregistry.net` and honours it only on its trusted
`workers.dev` origin.

The upstream client at `src/upstream-client/` is the **only** module that
talks to `MOTHERSHIP_URL`. It adds a token-bucket rate limit, a circuit
breaker, and a typed `UpstreamError` taxonomy. If the hosted registry is down
or rejects a call, the local node stays up and returns an upstream error or the
local-only view.

## Hosted service compatibility

The local node and hosted service (`api.skillsregistry.net`) share SDK
contracts, but their public endpoints differ. The hosted MCP endpoint currently
offers seven tools; the local node advertises five, with some tools returning
empty results in air-gap mode. Check these REST differences before reusing a
request across deployments:

| Concern | Local (`apps/local`) | Mothership (`api.skillsregistry.net`) |
|---|---|---|
| Health | `GET /health` **and** `GET /v1/health` | `GET /health` **and** `GET /v1/health` |
| Search verb | `GET /v1/search?q=…` | `POST /v1/search` (JSON body) |
| Search query field | `q` (query param) | `query` (**required**, body) |
| Search tenant | `X-Tenant-Id` header (optional) | `tenantId` (**required**, body) |
| Search trust floor | `minTrust` (0..1), `allowVulnerable` (`true`/`false`) query params | `minTrust`, `allowVulnerable` (body) |
| Hits array | `.skills[]` | `.results[]` |

Both deployments answer `GET /health` and `GET /v1/health`, so liveness probes
can use either path on either host. The **search** surface is intentionally
different: the local node ships a simple `GET` for quick single-operator use;
the mothership takes a richer `POST` (confidence tiers, filters, tenant
scoping). Concrete examples:

```bash
# Local — GET, `q`, `.skills[]`
curl -s 'http://localhost:3000/v1/search?q=kubernetes%20mcp&limit=2' | jq '.skills'

# Mothership — POST, `query`+`tenantId`, `.results[]`
curl -s -X POST https://api.skillsregistry.net/v1/search \
  -H 'content-type: application/json' \
  -d '{"query":"kubernetes mcp","tenantId":"public","limit":2}' | jq '.results'
```

`appetite` sets the default trust floor for a local search. `minTrust` and
`allowVulnerable` each override their part of it; a malformed or out-of-range
value is a `400 bad_request`. The MCP `search_skills` tool takes the same two
arguments (as a JSON number and boolean).

```bash
curl -s 'http://localhost:3000/v1/search?q=kubernetes%20mcp&minTrust=0.9&allowVulnerable=false' | jq '.skills'
```

Aligning the search request/response shapes (a `POST /v1/search` alias on the
local node, or a mothership `q`/`.skills[]` compat layer) is a larger contract
decision tracked separately; the matrix above is the source of truth until then.

## Auth model

Two-tier by design:

- **Loopback (127.0.0.1 / ::1)** — the admin API (`/v1/admin/*`) and migration
  door (`/v1/migrate/*`) skip the bearer entirely from localhost, so the admin
  UI at `http://127.0.0.1:3000/admin/` needs no token. This is intentional: on
  a single-operator local node, requiring a login on `curl 127.0.0.1:…` is
  ceremony. The bypass keys on the socket's remote address and fails **closed**
  — unknown / missing addresses require the token.
- **Over-network** (Docker bridge, LAN) — the admin/migrate **APIs** require
  `Authorization: Bearer $ADMIN_TOKEN`; the static UI shell (no secrets) loads
  for anyone and prompts for the `ADMIN_TOKEN` on its first API call, sending it
  as a bearer thereafter. This is what makes the dashboard usable under the
  default Docker bridge publish, where the container only ever sees the bridge
  gateway IP and can never observe a loopback source (#44). For a pure-API
  deployment with no dashboard, keep the default loopback bind.
- **Reverse proxy on the same host** — if nginx, Caddy, Traefik, or a tunnel
  agent on the machine forwards to `127.0.0.1:3000`, every proxied request
  arrives from loopback and skips the bearer. Do not route `/v1/admin/*` or
  `/v1/migrate/*` through that proxy, or set `ADMIN_REQUIRE_TOKEN=true` in
  `.env` so loopback callers must present `Authorization: Bearer $ADMIN_TOKEN`
  as well.

**Host binds.** The Compose file publishes the app, Postgres and Ollama on
`127.0.0.1` only (#99): Postgres ships with a well-known password and
`POST /v1/skills` is unauthenticated on a single-tenant node, so nothing is
reachable from the LAN until you opt in. Exposing `APP_BIND=0.0.0.0` also
exposes the unauthenticated local publishing route; put the node behind your
own access control before serving it over a network. Set `POSTGRES_PASSWORD`
before you ever widen `POSTGRES_BIND`. All documented `.env` knobs (`SEARCH_*`, `BUDGET_*`,
`ARTIFACT_BASE_DIR`, `MCP_*`, …) reach the container via `env_file` (#98).

Public routes (`/v1/health`, `/v1/search`, `/v1/skills`, `/v1/skills/:id`,
`/v1/trust/score`, `/v1/leaderboards/:kind`, `/mcp`, `/mcp.json`,
`/.well-known/mcp.json`) have no auth in v1 — tenant scoping is advisory via
`X-Tenant-Id` header. The MCP tools are read-only, but the HTTP
`POST /v1/skills` route writes to the local index without authentication.

### Admin and migration API

Mutating operator routes (all gated by `adminAuth`). Over-network callers
always need `Authorization: Bearer $ADMIN_TOKEN`. Loopback callers skip the
bearer by default; set `ADMIN_REQUIRE_TOKEN=true` to require the bearer there
too (for example behind a same-host reverse proxy):

| Method | Path | What it does |
|---|---|---|
| `GET` | `/v1/admin/budget` | Cached mothership budget snapshot (connected mode) |
| `POST` | `/v1/admin/budget/refresh` | Force-refresh budget from mothership |
| `POST` | `/v1/admin/reindex` | Embed published skills missing search index rows |
| `GET` | `/v1/admin/health` | Deep health: DB, embedder, upstream, migrations, embedding coverage |
| `GET` | `/v1/admin/skills` | Paginated local skill list (admin UI) |
| `PATCH` | `/v1/admin/skills/:id` | Lifecycle status transition on a local skill |
| `DELETE` | `/v1/admin/skills/:id` | Remove a skill from the local catalog |
| `POST` | `/v1/migrate/publish` | Push one local skill to the mothership (connected mode) |

## Abuse and cost controls

- **Keep the default loopback bind.** Every published port binds to `127.0.0.1`
  (`APP_BIND`). Only set `APP_BIND=0.0.0.0` on a trusted LAN.
- **If you put a same-host reverse proxy in front (nginx/Caddy), do not proxy
  `/v1/admin/*` or `/v1/migrate/*`.** Every proxied request arrives from
  loopback and would skip the `ADMIN_TOKEN` check. If you must proxy them, set
  `ADMIN_REQUIRE_TOKEN=true` first (see [Auth model](#auth-model)). Rate limits
  and body-size caps at the proxy are fine for the public read routes
  (`/v1/search`, `/v1/skills` GET, `/mcp`).
- **When calling the hosted registry (connected mode),** honour its
  `X-RateLimit-*` and `Retry-After` response headers.

## Admin UI

Open `http://localhost:3000/admin/` from the same machine with the default
Compose bind. The static UI can also load over a network if you enable
`APP_BIND=0.0.0.0`; its data requests then require `ADMIN_TOKEN`. Six pages:

| Route | What |
|---|---|
| `/admin/` | Dashboard: health probes + budget gauge, auto-refreshes every 30s |
| `/admin/health/` | Per-subsystem probe view (db, embedder, mothership, migrations) |
| `/admin/budget/` | Mothership budget snapshot + refresh button |
| `/admin/skills/` | Indexed skills, newest first |
| `/admin/migration/` | Per-row "Publish to mothership" action + status pill |
| `/admin/mcp/` | Endpoint / discovery status / curl + Claude Desktop snippets |

## MCP client wiring

Point any MCP client at `http://localhost:3000/mcp`. The `/admin/mcp/` page
generates copy-paste config for Claude Desktop; the equivalent by hand for
`~/.config/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "skillsregistry": {
      "command": "npx",
      "args": ["mcp-remote", "http://localhost:3000/mcp"]
    }
  }
}
```

Discovery lives at `GET /.well-known/mcp.json` (RFC 8615) with an alias at
`GET /mcp.json`. Five tools advertised, all read-only:

- `search_skills` — fused vector + text search over the local index
- `get_skill` — lookup by id / slug / mothership_skill_id
- `list_leaderboard` — trust / trending / agents / composed / forked (needs
  connected mode)
- `get_trust_breakdown` — the 7-dimension trust slice + tier (needs
  connected mode; falls back to `{ found: false }` in air-gap)
- `resolve_composition` — composition lineage lookup (returns
  `{ found: false }` in v1 — no local composition index yet)

## Local development

For editing the SDK packages or the app itself:

```bash
# Install workspace deps + build every @skillsregistry/* package.
pnpm install
pnpm --filter '@skillsregistry/*' build

# Postgres + Ollama from the compose file (skip the app container).
cd apps/local
docker compose up -d postgres ollama ollama-init

# Point the local dev server at those bindings.
export DATABASE_URL='postgres://skillsregistry:skillsregistry@localhost:5432/skillsregistry'
export ADMIN_TOKEN='dev-token'
export OLLAMA_URL='http://localhost:11434'

# Watch mode with tsx.
pnpm --filter @skillsregistry/local dev
```

Admin UI dev server (standalone Astro at `:4321`, proxies API calls through
to `:3000`):

```bash
pnpm --filter @skillsregistry/local-web dev
```

Run the workspace tests and typechecks:

```bash
pnpm -w -r test
pnpm -w -r typecheck
```

## Environment variables

Only two are required — everything else has a sensible default in
`src/config.ts`. See `.env.example` for the full annotated list.

| Var | Required? | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | ✓ | — | libpq connection string to Postgres 16 + pgvector |
| `ADMIN_TOKEN` | ✓ | — | Bearer token for over-network admin/migration calls |
| `ADMIN_REQUIRE_TOKEN` | | `false` | When `true`, loopback callers must send the bearer too (use behind a same-host reverse proxy) |
| `PORT` | | `3000` | HTTP bind port |
| `UPSTREAM_SEARCH_FALLBACK` | | `false` | When connected, fall back to mothership search on local miss |
| `SEARCH_TIER1_THRESHOLD` | | — | Optional tier-1 confidence cutoff (unset ⇒ domain default) |
| `SEARCH_TIER2_THRESHOLD` | | — | Optional tier-2 confidence cutoff |
| `SEARCH_CACHE_TTL_TIER1` | | `3600` | Result-cache TTL (seconds) for tier-1 hits |
| `SEARCH_CACHE_TTL_TIER2` | | `1800` | Tier-2 cache TTL |
| `SEARCH_CACHE_TTL_TIER3` | | `600` | Tier-3 cache TTL |
| `EMBEDDER` | | `ollama` | Use `ollama`; `upstream` currently fails at boot |
| `OLLAMA_URL` | | `http://localhost:11434` | Ollama server for local embeddings |
| `OLLAMA_EMBEDDING_MODEL` | | `nomic-embed-text` | 768-dim; matches the schema baseline |
| `MOTHERSHIP_URL` | | — | Unset ⇒ air-gap mode. Hosted writes need the operator-provided `workers.dev` origin; `api.skillsregistry.net` is read-only. See [Connected](#connected) |
| `MOTHERSHIP_API_KEY` | | — | Required if `MOTHERSHIP_URL` is set. Operator-issued write key, sent as `Authorization: Bearer`. No self-serve keys |
| `TENANT_ID` | | — | Required if `MOTHERSHIP_URL` is set. Sent as `X-Tenant-Id`; a scoping hint, not a credential |
| `LOG_FORMAT` | | `json` | `json` (NDJSON for log collectors) or `pretty` (dev) |
| `LOG_LEVEL` | | `info` | `trace` / `debug` / `info` / `warn` / `error` / `fatal` |

## Backup and restore

Postgres data and Ollama model weights live in Docker volumes (`postgres-data`,
`ollama-models`). They survive `docker compose down`, but **`docker compose
down -v` deletes them permanently** — take a backup first.

**Logical backup (recommended):**

```bash
docker compose exec -T postgres pg_dump -U skillsregistry -d skillsregistry -Fc \
  > "skillsregistry-$(date +%F).dump"
```

**Restore** (stack running, target DB already exists with pgvector):

```bash
docker compose exec -T postgres pg_restore -U skillsregistry -d skillsregistry \
  --clean --if-exists < skillsregistry-YYYY-MM-DD.dump
```

**Volume snapshot (cold):** stop Postgres, archive the volume, then start again
(volume name is `<compose-project>_postgres-data`; default project name is the
directory name, e.g. `local_postgres-data` when run from `apps/local`):

```bash
docker compose stop postgres
docker run --rm -v local_postgres-data:/data -v "$PWD:/backup" alpine \
  tar czf /backup/postgres-data.tgz -C /data .
docker compose start postgres
```

Restore by extracting into a fresh `postgres-data` volume before first boot.
The `ollama-models` volume can be re-pulled; backing it up is optional.

## Troubleshooting

**`ADMIN_TOKEN is required — set it in .env` on `docker compose up`.**
`docker-compose.yml` uses `${ADMIN_TOKEN:?…}` to fail-fast when the var is
unset. Edit `apps/local/.env` and add a value; `.env.example` won't be
picked up automatically (name it `.env`).

**The app stays in startup while Ollama downloads the model.**
`docker compose logs ollama-init` shows the pull progress. The app starts
after the model is ready.

**`upstream_not_configured` on `/v1/trust/score`.** Expected in air-gap
mode — the local node has no scoring engine. Connected mode does not fix this
today: the hosted registry does not implement the upstream route the node calls
(see [Connected](#connected)).

**Admin UI prompts for a token.** Enter the `ADMIN_TOKEN` from your `.env`.
Docker bridge requests require it even when you open the UI from the same
machine. Keep the default loopback bind unless you have network access
controls in front of the node.

**Port 3000 already in use.** Set `PORT=3001` (or any free port) in `.env`
and re-`up -d`. The compose file uses
`"${APP_BIND:-127.0.0.1}:${PORT:-3000}:3000"`.

## Implementation notes

The current local node implements its HTTP routes in `src/routes/`, MCP adapters
in `src/mcp/`, and configuration in `src/config.ts`. See those files and the
workspace tests for behavior details. Known limits: local composition lookup
always reports no match, upstream embeddings are not implemented, and hosted
trust scoring requires provisioned connected-mode credentials.

## License

Apache-2.0
