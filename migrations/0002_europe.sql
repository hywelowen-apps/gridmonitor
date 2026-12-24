-- Coal (with oil) and pumped storage used to be counted in `other`.
-- Rows written before this change keep NULL here until the backfill is re-run.
ALTER TABLE live ADD COLUMN coal REAL;
ALTER TABLE live ADD COLUMN storage REAL;
ALTER TABLE hh ADD COLUMN coal REAL;
ALTER TABLE hh ADD COLUMN storage REAL;
ALTER TABLE daily ADD COLUMN coal REAL;
ALTER TABLE daily ADD COLUMN storage REAL;

-- Half-hourly (or hourly) data for other European countries, kept for two weeks.
-- `other IS NOT NULL` marks rows with generation; the rest hold only prices or flows.
-- A NULL source is one the country does not report.
CREATE TABLE eu (
  country TEXT NOT NULL,
  ts INTEGER NOT NULL,
  wind REAL, gas REAL, hydro REAL, solar REAL, biomass REAL, nuclear REAL,
  imports REAL, coal REAL, storage REAL, other REAL,
  price REAL, -- EUR/MWh
  PRIMARY KEY (country, ts)
) WITHOUT ROWID;

CREATE TABLE eu_daily (
  country TEXT NOT NULL,
  ts INTEGER NOT NULL,
  hours REAL NOT NULL, -- hours of data present that day
  wind REAL, gas REAL, hydro REAL, solar REAL, biomass REAL, nuclear REAL,
  imports REAL, coal REAL, storage REAL, other REAL,
  price REAL,
  PRIMARY KEY (country, ts)
) WITHOUT ROWID;

-- Latest cross-border flows, and the spacing of each country's data.
CREATE TABLE eu_status (
  country TEXT PRIMARY KEY,
  step INTEGER NOT NULL,
  links TEXT NOT NULL, -- JSON: neighbour -> MW (positive = import)
  links_at INTEGER     -- when those flows were measured
) WITHOUT ROWID;
