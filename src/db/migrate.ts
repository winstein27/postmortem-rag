import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";

/** Repository root `migrations/`, from both `src/db` (tsx) and `dist/db` (build). */
export const migrationsDir = fileURLToPath(
  new URL("../../migrations/", import.meta.url),
);

const migrationFileName = /^(\d{4})_[a-z0-9_]+\.sql$/;

/** Arbitrary constant key for `pg_advisory_lock`, shared by every runner of this project. */
const migrationLockId = 7_316_420_195;

/**
 * Returns the versions (file names without `.sql`) still to apply, in order.
 * Throws on a `.sql` file that does not follow `NNNN_name.sql` or on a repeated number,
 * so a misnamed file fails loudly instead of being skipped or applied out of order.
 */
export function pendingMigrations(
  fileNames: readonly string[],
  applied: ReadonlySet<string>,
): string[] {
  const sqlFiles = fileNames.filter((name) => name.endsWith(".sql")).sort();
  const seenNumbers = new Set<string>();

  for (const name of sqlFiles) {
    const match = migrationFileName.exec(name);
    if (!match?.[1]) {
      throw new Error(
        `Invalid migration file name "${name}": expected NNNN_name.sql.`,
      );
    }
    if (seenNumbers.has(match[1])) {
      throw new Error(`Duplicate migration number ${match[1]} in "${name}".`);
    }
    seenNumbers.add(match[1]);
  }

  return sqlFiles
    .map((name) => name.slice(0, -".sql".length))
    .filter((version) => !applied.has(version));
}

/**
 * Applies the pending migrations in `dir`, each in its own transaction, and returns
 * the versions applied. An advisory lock keeps two runners from applying the same file.
 */
export async function migrate(pool: pg.Pool, dir: string): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [migrationLockId]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    text        PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const { rows } = await client.query<{ version: string }>(
      "SELECT version FROM schema_migrations",
    );
    const pending = pendingMigrations(
      await readdir(dir),
      new Set(rows.map((row) => row.version)),
    );

    for (const version of pending) {
      const sql = await readFile(join(dir, `${version}.sql`), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (version) VALUES ($1)",
          [version],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${version} failed.`, { cause: err });
      }
    }

    return pending;
  } finally {
    await client
      .query("SELECT pg_advisory_unlock($1)", [migrationLockId])
      .catch(() => undefined);
    client.release();
  }
}

async function main() {
  const { pool } = await import("./pool.js");
  try {
    const applied = await migrate(pool, migrationsDir);
    console.log(
      applied.length === 0
        ? "No pending migrations."
        : `Applied ${applied.length} migration(s): ${applied.join(", ")}.`,
    );
  } finally {
    await pool.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
