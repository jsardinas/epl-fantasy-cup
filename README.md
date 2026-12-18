# Copa de Invierno

Website and data sync for our EPL Fantasy draft league (league 2808), backed by a Neon Postgres database.

| Folder | What it is | Vercel project |
|---|---|---|
| [`web/`](web/) | The site: static pages (no build step) plus read-only API functions in `web/api/` (`/api/standings`, `/api/trades`). | `epl-fantasy-cup` |
| [`sync/`](sync/) | TypeScript functions that pull data from the draft API into the database. A Vercel cron calls `/api/update-current-week` nightly; every endpoint needs `Authorization: Bearer <CRON_SECRET>`. | `epl-fantasy-sync` |
| [`db/migrations/`](db/migrations/) | Database schema changes, numbered and applied in order. Shared by both projects. | — |

`web/` and `sync/` are independent: each has its own `package.json`, `node_modules`, `.env.local` and Vercel link (`.vercel/`).

## Data flow

1. **sync** (nightly): team points and bonus, cup group places, trades and players, each player's points per game week, and the trade fairness scores (track record, computed once per trade; impact and impact extended, rebuilt every run).
2. **web**: the pages call `web/api/*`, which only read from the database.

## Local setup

```sh
cd web  && npm install   # needs web/.env.local with DATABASE_URL
cd sync && npm install   # needs sync/.env.local with DATABASE_URL and CRON_SECRET (see sync/.env.example)
cd sync && npm run typecheck
```

## Deploying

Both Vercel projects are connected to this GitHub repo, each with its own Root Directory (`web` and `sync`):

- **Push to `master`** deploys both projects to production.
- **Push any other branch** to get preview deployments of both.

The sync's nightly crons are defined in [`sync/vercel.json`](sync/vercel.json).

## Database migrations

Files in `db/migrations/` are plain SQL, applied by hand in number order. A migration that removes or renames something the live code still uses must wait until both projects are deployed (see 008/009 and 012/013).

Older migrations say "epl-fantasy-function". That was the sync project's name before it moved into `sync/`.

## History

Both projects keep their full history. The sync project lived in its own repository until it was merged in here. Use `git log --follow <file>` to see a file's history from before the move.
