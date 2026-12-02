# @fluxkit/api

NestJS API: core domains and feature modules, REST + OpenAPI.

Status: empty scaffold. See `docs/files/workspace.md`.

API spec files run in four isolated Vitest forks by default. Each worker gets PostgreSQL database
`<base>_w<N>_test` (`<base>` is the configured database name without its final `_test`) and Redis
logical DB `D+N`, where `D` is the index in `REDIS_URL` (default 0). Use a disposable PostgreSQL
instance with `CREATEDB` privileges and reserve the worker names and Redis DBs for testing. Only
one API test run per base database is allowed at a time. Run
`pnpm --filter @fluxkit/api test --maxWorkers=1` for serial execution.
