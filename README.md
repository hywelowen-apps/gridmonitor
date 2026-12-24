# GB Grid Monitor

Live and historical electricity data for Great Britain, on Cloudflare Workers.

- `src/` – Worker: a cron job polls the sources into D1; `/api/live` and `/api/history?range=day|week|year` serve them
- `web/`, `index.html` – dashboard (plain TypeScript and SVG, bundled by Vite)
- `scripts/backfill.ts` – loads the past year; safe to re-run, for example after an outage of more than 6 days

## Phone app

The dashboard is an installable web app: `public/manifest.webmanifest` and the icons make it
installable, and `public/sw.js` keeps the last page and figures for use offline. Installed
copies pick up a new deployment the next time they open with a signal. The service worker
only runs in built versions (`npx vite build`), not under `vite dev`.

## Run locally

    npm install
    npm run db:migrate
    npm run backfill
    npm run dev

Cron jobs do not fire by themselves locally. To fetch new data, open
`/cdn-cgi/handler/scheduled?cron=*/5+*+*+*+*` on the dev server, or re-run the backfill.
Half-hourly sources are only polled at 5, 15, 35 and 45 minutes past the hour.
Between 02:00 and 06:00 UTC the :15 and :45 runs re-read the previous two days in six-hour
slices (`src/window.ts`), so that each run stays within the free plan's 10 ms of CPU.

`npm test` runs the unit tests and `npm run check` the type checks.

## Deploy

    npx wrangler login
    npx wrangler d1 create gridmonitor     # add the printed database_id to wrangler.jsonc
    npm run db:migrate:remote
    npm run backfill:remote
    npm run deploy

## Data

| Source | Used for | Interval |
|---|---|---|
| Elexon Insights | metered generation, interconnectors, frequency, price | 5 min / 30 min |
| Sheffield Solar PV_Live | solar estimate | 30 min |
| NESO Data Portal | embedded wind estimate, fallback solar | 30 min |
| Carbon Intensity API | carbon intensity | 30 min |

"Demand" is metered generation plus net imports plus the wind and solar estimates.
Gaps in a source are drawn as gaps. Keep the attribution in the page footer: Elexon's licence requires it.

## Licence

The code is under the [MIT licence](LICENSE). The data is not covered by it: each source above has its own terms.

Inspired by Kate Morley's [National Grid: Live](https://grid.iamkate.com/).
