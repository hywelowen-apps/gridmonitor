/** Shared by the backfill scripts. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const target = process.argv[2] ?? "";
if (target !== "--local" && target !== "--remote") throw new Error("Pass --local or --remote");

/** Runs jobs a few at a time, retrying each, to stay gentle on free public APIs. */
export async function pool<T>(jobs: (() => Promise<T>)[], size = 5): Promise<T[]> {
  const out: T[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < jobs.length) {
      const i = next++;
      for (let tries = 1; ; tries++) {
        try { out[i] = await jobs[i]!(); break; } catch (err) {
          if (tries === 4) throw err;
          await new Promise((r) => setTimeout(r, 1000 * 2 ** tries));
        }
      }
    }
  }));
  return out;
}

/** Fills ?1 in a statement with the data as JSON, in pieces: D1 caps a statement at 100 KB. */
export function inline(sql: string, data: unknown[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < data.length; i += 200) {
    out.push(sql.replaceAll("?1", () => `'${JSON.stringify(data.slice(i, i + 200)).replaceAll("'", "''")}'`) + ";");
  }
  return out;
}

export function load(sql: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "gridmonitor-"));
  try {
    const file = join(dir, "backfill.sql");
    writeFileSync(file, sql.join("\n"));
    const run = spawnSync("npx", ["wrangler", "d1", "execute", "DB", target, "--yes", "--file", file], { stdio: "inherit" });
    process.exitCode = run.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true });
  }
}
