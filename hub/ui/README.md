# dSentry UI

The dSentry dashboard is a React 19 and TypeScript application built with Vite. It talks to the FastAPI service through the generated client in `src/client`.

## Development

```bash
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

The Vite development server proxies `/api` to the backend. Set `VITE_PROXY_TARGET` when the backend is not running at the default target in `vite.config.ts`.

## Commands

| Command | Purpose |
|---|---|
| `pnpm dev` | Start the development server |
| `pnpm build` | Type-check and build the production bundle |
| `pnpm typecheck` | Run TypeScript without emitting files |
| `pnpm lint` | Run Oxlint |
| `pnpm check` | Run typecheck, lint, and build |
| `pnpm codegen` | Regenerate `src/client` from `openapi.json` |

Vitest covers formatting and metric-mapping helpers (`src/lib/*.test.ts`). Run with `pnpm test`.

## Structure

- `src/pages` contains route-level screens.
- `src/components` contains reusable page and UI components.
- `src/context` contains providers and their separate hooks.
- `src/lib` contains API, formatting, and metric helpers.
- `src/client` is generated code. Update `openapi.json` and run `pnpm codegen`; do not hand-edit generated files.

Environment variables and proxy behavior are documented in `.env.example`.

## Monitoring dashboard

The authenticated landing page at `/` summarizes all active drives. It refreshes once a minute while visible. Choose a health category to open the filtered inventory, or select an event to open the drive’s event history. The inventory URL keeps the search, filters, sort order and page. The browser remembers the list or card layout.

Deploy the UI with the matching hub API. The overview uses two authenticated endpoints.

- `GET /devices/summary` returns active capacity and health counts. Failed SMART checks and critical thresholds take priority over warnings. Remaining drives are healthy only when SMART is enabled and the check passed.
- `GET /devices/temperatures?period=24h` also accepts `7d` and `30d`. Each point covers 30 minutes, 3 hours or 12 hours respectively. Each reporting drive contributes equally to the average. The peak is the highest recorded sample. Gaps indicate missing samples. A metrics outage leaves the SQLite-backed health summary available.

The [illustrations](ARTWORK.md) and fonts are served locally.
