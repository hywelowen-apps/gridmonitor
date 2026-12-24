-- All timestamps are unix seconds (UTC) at the START of the period. Power is in MW.

-- 5-minute metered generation, kept for a few days (day chart and "now" panel).
CREATE TABLE live (
  ts INTEGER PRIMARY KEY,
  wind REAL, gas REAL, hydro REAL, biomass REAL, nuclear REAL, imports REAL, other REAL,
  frequency REAL,
  links TEXT -- JSON: interconnector code -> MW (positive = import)
);

-- Half-hourly data, kept indefinitely (week chart). Rows for future periods can
-- exist holding only NESO's embedded forecasts; `wind IS NOT NULL` excludes them.
CREATE TABLE hh (
  ts INTEGER PRIMARY KEY,
  wind REAL, gas REAL, hydro REAL, biomass REAL, nuclear REAL, imports REAL, other REAL,
  embedded_wind REAL, -- NESO estimate: wind farms the metered feed cannot see
  solar_pv REAL,      -- Sheffield PV_Live estimate (preferred)
  solar_neso REAL,    -- NESO estimate (fallback)
  price REAL,         -- GBP/MWh
  carbon REAL         -- gCO2/kWh
);

-- Daily means derived from hh (year chart), so a year costs ~365 row reads.
CREATE TABLE daily (
  ts INTEGER PRIMARY KEY,
  n INTEGER NOT NULL, -- half-hours present that day
  wind REAL, gas REAL, hydro REAL, solar REAL, biomass REAL, nuclear REAL, imports REAL, other REAL,
  price REAL, carbon REAL
);
