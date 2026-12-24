# GB Grid Monitor

Live and historical electricity data for Great Britain and 26 other European countries, on Cloudflare Workers.

- `src/` – Worker: a cron job polls the sources into D1; `/api/live` and `/api/history?range=day|week|year` serve them
- `web/`, `index.html` – dashboard (plain TypeScript and SVG, bundled by Vite)
- `scripts/backfill.ts` – loads the past year; safe to re-run, for example after an outage of more than 6 days

## Phone app

The dashboard is an installable web app: `public/manifest.webmanifest` and the icons make it
installable, and `public/sw.js` keeps the last page and figures for use offline. Installed
copies pick up a new deployment the next time they open with a signal. The service worker
only runs in built versions (`npx vite build`), not under `vite dev`.

## Countries

Great Britain comes from Elexon, NESO, Sheffield Solar and the Carbon Intensity API, every five
minutes. The others (`src/countries.ts`) are read one a minute in turn, generation and then
flows with prices, so each is refreshed about hourly (`src/europe.ts`):

- Generation and flows: chart files of [Energy-Charts](https://www.energy-charts.info/llms.txt)
  (Fraunhofer ISE), free for non-commercial use with attribution. Figures arrive 1.5 to 7 hours late.
- Prices: [SMARD](https://www.smard.de) (CC BY 4.0) and, for Spain, Red Eléctrica. Do not use
  the prices in the Energy-Charts files: they are licensed and may not be republished.
- Carbon intensity is estimated from the mix (`estimateCarbon` in `src/model.ts`).

"Low-carbon" is renewables plus nuclear, as a share of what the country itself generates.

## Run locally

    npm install
    npm run db:migrate
    npm run backfill
    npm run backfill:europe
    npm run dev

Cron jobs do not fire by themselves locally. To fetch new data, open
`/cdn-cgi/handler/scheduled?cron=*+*+*+*+*` on the dev server, or re-run the backfills.
Which country a run fetches depends on the minute.
Half-hourly sources are only polled at 6, 16, 36 and 46 minutes past the hour.
Between 02:00 and 06:00 UTC the :16 and :46 runs re-read the previous two days in six-hour
slices (`src/window.ts`), so that each run stays within the free plan's 10 ms of CPU.

`npm test` runs the unit tests and `npm run check` the type checks.

## Deploy

    npx wrangler login
    npx wrangler d1 create gridmonitor     # add the printed database_id to wrangler.jsonc
    npm run db:migrate:remote
    npm run backfill:remote
    npm run backfill:europe:remote
    npm run deploy

## Data for Great Britain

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
