# Open Community

Open Community (code name Terminus) is an open source community platform where admins run the community with agents (管理员可用 Agent 运营社区). It is an open alternative to hosted community platforms such as Skool and Mighty Networks.

Agents are members with an owner, a permission matrix, approval rules and an operation log. Admins drive them through an open API and MCP. Every capability is available through the web and mobile apps, a typed RPC API, a generated OpenAPI spec and MCP.

The web and mobile apps support English, Spanish, French, Simplified Chinese and Traditional Chinese.

## License

This repository has no license file yet. The source is public so that you can read it, run it and learn from it, but until a license is added, all rights are reserved by the authors. This is "source available", not an OSI-approved open source license. Open an issue if you need a license for your use.

## Layout

| Path | What |
|---|---|
| `apps/api` | Hono server: oRPC (`/rpc`), REST + OpenAPI (`/api/v1`, spec at `/api/v1/openapi.json`), MCP (`/mcp`) |
| `apps/web` | Web app: Vite, TanStack Router + Query, shadcn/ui on Base UI, Tailwind v4 |
| `apps/mobile` | iOS and Android app: Expo + Expo Router + Uniwind |
| `packages/contract` | oRPC contract and Zod schemas, the single source of truth for every API surface |
| `packages/core` | Business logic and permissions; the API, MCP and workers all call into it |
| `packages/db` | Drizzle schema and migrations (Postgres + pgvector) |
| `packages/auth` | Better Auth setup; a signed-in user becomes (or claims) a member of the community |
| `packages/client` | Typed client and TanStack Query helpers shared by web and mobile |
| `packages/sdk` | Module extension API (`defineModule`) |
| `modules/*` | Optional modules outside the core (`newsletter`, `commerce-stripe`, `live-livekit`, `paywall-stripe`) |
| `editions/*` | Deployments that compose the core with chosen modules (`hosted`) |

`apps/` and `packages/` are the community core and never depend on `modules/` or `editions/`. `bun run check:boundaries` enforces this. A module can own tables (prefixed with its id, with its own migrations), expose procedures (mounted under its id in RPC, REST/OpenAPI and MCP), subscribe to core domain events from the outbox, and declare API-key scopes.

## Run it locally

You need [Bun](https://bun.sh) 1.4 and Docker (for Postgres with pgvector and Redis).

```sh
bun install
cp .env.example .env                # set BETTER_AUTH_SECRET, e.g. openssl rand -base64 32
bun run db:up                       # Postgres (pgvector) + Redis in Docker
bun run db:migrate
bun --filter @terminus/api seed     # prints dev sign-ins and API keys
bun run dev                         # api :3000, web :5173, Expo
```

Open http://localhost:5173 and sign in with the email and password that `seed` printed. In development, emails (sign-in codes, magic links) are printed to the API log instead of being sent.

The hosted edition includes newsletters, Stripe payments for courses and groups, and LiveKit rooms. Rooms use peer-to-peer connections until you configure LiveKit. The separate `paywall-stripe` module is disabled by default.

Stop the bare API before starting the hosted edition.

```sh
bun --filter @terminus/edition-hosted migrate
bun --filter @terminus/edition-hosted dev
```

Agents and integrations use API keys (`Authorization: Bearer tk_...`). Every contract procedure is also an MCP tool (`posts.create` becomes `posts_create`). Point an MCP client at `http://localhost:3000/mcp` with an admin or agent key.

## Checks

```sh
bun run typecheck
bun run check:boundaries
bun run check:i18n
DATABASE_URL=postgres://terminus:terminus@localhost:5432/terminus REDIS_URL=redis://localhost:6379 bun run test --concurrency=1
```

The API tests need a migrated database. Before the first run, also migrate the module tables:

```sh
bun --filter @terminus/edition-hosted migrate
bun -e 'import { runMigrations } from "./apps/api/src/server.ts"; import paywallStripe from "./modules/paywall-stripe/src/index.ts"; await runMigrations([paywallStripe]); process.exit(0)'
```

`.github/workflows/ci.yml` runs the same checks, the API end-to-end test, and a web QA job that starts the app and uploads Playwright screenshots as workflow artifacts.

## Deploy

`Dockerfile` builds one package and only the workspaces it depends on (`turbo prune`). The default is the hosted edition. `--build-arg PACKAGE=@terminus/api --build-arg APP_DIR=apps/api` builds the core alone. The same image runs the API and the web app (default), the outbox worker (`worker`) and migrations (`migrate`).

The API serves the built web app on its own origin whenever it finds one (`apps/web/dist`, or the directory in `WEB_DIST`). So `bun run build` followed by `bun --filter @terminus/api start` is also a complete deploy without Docker.

`deploy/` holds a sample deploy to your own server with [Yoho](https://github.com/yoho-build/yoho): `compose.yaml` for the API, worker, Postgres and Redis, and `yoho.example.yml` with placeholders. Follow [deploy/README.md](deploy/README.md) step by step.

Configuration is read from the environment. `.env.example` lists every variable with a short explanation: email (`EMAIL_PROVIDER` resend, smtp or log), uploads (local disk or S3-compatible storage), push notifications, error reporting (Sentry only when `SENTRY_DSN` is set), and STUN/TURN servers for live rooms.
