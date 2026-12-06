import { randomUUID } from "node:crypto";
import pg from "pg";
import { env } from "../../src/config/env.js";
import { migrate, migrationsDir } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";

/**
 * Runs `fn` against a new database with every migration applied, through the
 * application pool (pgvector and date parsers). The database is dropped afterwards.
 * `adminPool` connects to the development database only to create and drop it.
 */
export async function withMigratedDatabase(
  adminPool: pg.Pool,
  fn: (pool: pg.Pool) => Promise<void>,
) {
  const name = `store_test_${randomUUID().replaceAll("-", "")}`;
  await adminPool.query(`CREATE DATABASE ${name}`);

  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${name}`;
  try {
    // Plain pool: createPool registers the vector type, which does not exist before the first migration
    const migrationPool = new pg.Pool({ connectionString: url.toString() });
    try {
      await migrate(migrationPool, migrationsDir);
    } finally {
      await migrationPool.end();
    }

    const pool = createPool(url.toString());
    try {
      await fn(pool);
    } finally {
      await pool.end();
    }
  } finally {
    // No FORCE, as in migrate.integration.test.ts: a plain DROP waits for the closed
    // connections to exit and fails loudly if a test leaked one.
    await adminPool.query(`DROP DATABASE ${name}`);
  }
}
