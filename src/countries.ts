/** Shared by the Worker, the backfill script and the browser. */
export interface Country {
  code: string;
  name: string;
  timeZone: string;
  /** SMARD series number, for countries whose day-ahead price it publishes openly. */
  smard?: number;
  /** Where one price zone stands in for a whole country. */
  priceZone?: string;
}

export const GB: Country = { code: "gb", name: "Great Britain", timeZone: "Europe/London" };

/**
 * Countries for which Energy-Charts publishes a full fuel breakdown within a few hours.
 * Denmark's breakdown stopped in late 2026, and the western Balkans run a day or more behind.
 */
export const EUROPE: Country[] = [
  { code: "at", name: "Austria", timeZone: "Europe/Vienna", smard: 4170 },
  { code: "be", name: "Belgium", timeZone: "Europe/Brussels", smard: 4996 },
  { code: "bg", name: "Bulgaria", timeZone: "Europe/Sofia" },
  { code: "hr", name: "Croatia", timeZone: "Europe/Zagreb" },
  { code: "cz", name: "Czechia", timeZone: "Europe/Prague", smard: 261 },
  { code: "ee", name: "Estonia", timeZone: "Europe/Tallinn" },
  { code: "fi", name: "Finland", timeZone: "Europe/Helsinki" },
  { code: "fr", name: "France", timeZone: "Europe/Paris", smard: 254 },
  { code: "de", name: "Germany", timeZone: "Europe/Berlin", smard: 4169 },
  { code: "gr", name: "Greece", timeZone: "Europe/Athens" },
  { code: "hu", name: "Hungary", timeZone: "Europe/Budapest", smard: 262 },
  { code: "ie", name: "Ireland", timeZone: "Europe/Dublin" },
  { code: "it", name: "Italy", timeZone: "Europe/Rome", smard: 255, priceZone: "northern Italy" },
  { code: "lv", name: "Latvia", timeZone: "Europe/Riga" },
  { code: "lt", name: "Lithuania", timeZone: "Europe/Vilnius" },
  { code: "lu", name: "Luxembourg", timeZone: "Europe/Luxembourg", smard: 4169 },
  { code: "nl", name: "Netherlands", timeZone: "Europe/Amsterdam", smard: 256 },
  { code: "no", name: "Norway", timeZone: "Europe/Oslo", smard: 4997, priceZone: "southern Norway" },
  { code: "pl", name: "Poland", timeZone: "Europe/Warsaw", smard: 257 },
  { code: "pt", name: "Portugal", timeZone: "Europe/Lisbon" },
  { code: "ro", name: "Romania", timeZone: "Europe/Bucharest" },
  { code: "sk", name: "Slovakia", timeZone: "Europe/Bratislava" },
  { code: "si", name: "Slovenia", timeZone: "Europe/Ljubljana", smard: 260 },
  { code: "es", name: "Spain", timeZone: "Europe/Madrid" },
  { code: "se", name: "Sweden", timeZone: "Europe/Stockholm", smard: 258, priceZone: "southern Sweden" },
  { code: "ch", name: "Switzerland", timeZone: "Europe/Zurich", smard: 259 },
];

export const findCountry = (code: string | null | undefined): Country | undefined =>
  [GB, ...EUROPE].find((c) => c.code === code);
