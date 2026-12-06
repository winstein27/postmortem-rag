// Requires `npm run infra:up` (Postgres + pgvector on localhost:5432).
// Each test runs in a fresh database, so it never touches the development data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import pg from "pg";
import pgvector from "pgvector/pg";
import { env } from "../../src/config/env.js";
import { migrate, migrationsDir } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";

const adminPool = createPool(env.DATABASE_URL);
after(() => adminPool.end());

/** Runs `fn` against a new, empty database that is dropped afterwards. */
async function withTempDatabase(
  fn: (pool: pg.Pool, url: string) => Promise<void>,
) {
  const name = `migrate_test_${randomUUID().replaceAll("-", "")}`;
  await adminPool.query(`CREATE DATABASE ${name}`);

  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${name}`;
  // Plain pool: createPool registers the vector type, which does not exist before the first migration
  const pool = new pg.Pool({ connectionString: url.toString() });
  try {
    await fn(pool, url.toString());
  } finally {
    await pool.end();
    // No FORCE: pool.end() resolves before the server has closed the connections, and FORCE
    // would terminate them, raising an unhandled pool error. A plain DROP waits up to 5 s for
    // them to exit, and fails loudly if a test leaked a connection.
    await adminPool.query(`DROP DATABASE ${name}`);
  }
}

/** A directory of migration files for one test, removed afterwards. */
async function withMigrationFiles(
  files: Record<string, string>,
  fn: (dir: string) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "migrations-"));
  try {
    for (const [name, sql] of Object.entries(files)) {
      await writeFile(join(dir, name), sql);
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function tableNames(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
  );
  return rows.map((row) => row.table_name);
}

async function recordedVersions(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ version: string }>(
    "SELECT version FROM schema_migrations ORDER BY version",
  );
  return rows.map((row) => row.version);
}

describe("migrate", () => {
  it("applies every repository migration to an empty database, in order, and records them", async () => {
    const expected = (await readdir(migrationsDir))
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => name.replace(/\.sql$/, ""));

    await withTempDatabase(async (pool) => {
      assert.deepEqual(await migrate(pool, migrationsDir), expected);
      assert.deepEqual(await recordedVersions(pool), expected);
      assert.deepEqual(await tableNames(pool), [
        "chunks",
        "documents",
        "pipeline_versions",
        "schema_migrations",
      ]);
    });
  });

  it("does nothing on a second run", async () => {
    await withTempDatabase(async (pool) => {
      await migrate(pool, migrationsDir);
      assert.deepEqual(await migrate(pool, migrationsDir), []);
    });
  });

  it("rolls back a failing migration, keeps the ones before it, and does not record it", async () => {
    await withMigrationFiles(
      {
        "0001_ok.sql": "CREATE TABLE a (id int);",
        "0002_broken.sql":
          "CREATE TABLE b (id int); SELECT * FROM missing_table;",
      },
      async (dir) => {
        await withTempDatabase(async (pool) => {
          await assert.rejects(
            migrate(pool, dir),
            /Migration 0002_broken failed/,
          );

          assert.deepEqual(await tableNames(pool), ["a", "schema_migrations"]);
          assert.deepEqual(await recordedVersions(pool), ["0001_ok"]);
        });
      },
    );
  });

  it("applies and records a migration atomically: a failed record undoes the migration", async () => {
    // The file records its own version, so the runner's INSERT hits the primary key.
    // Without one transaction around both, table a would stay behind, applied but unrecorded.
    await withMigrationFiles(
      {
        "0001_records_itself.sql":
          "CREATE TABLE a (id int); INSERT INTO schema_migrations (version) VALUES ('0001_records_itself');",
      },
      async (dir) => {
        await withTempDatabase(async (pool) => {
          await assert.rejects(
            migrate(pool, dir),
            /Migration 0001_records_itself failed/,
          );

          assert.deepEqual(await tableNames(pool), ["schema_migrations"]);
          assert.deepEqual(await recordedVersions(pool), []);
        });
      },
    );
  });

  it("applies each migration once when two runners start at the same time", async () => {
    await withTempDatabase(async (pool) => {
      const [first, second] = await Promise.all([
        migrate(pool, migrationsDir),
        migrate(pool, migrationsDir),
      ]);

      const expected = await recordedVersions(pool);
      assert.ok(expected.length > 0);
      // One runner applies everything; the other waits for the lock and finds nothing pending
      assert.deepEqual(
        [first, second].sort((a, b) => a.length - b.length),
        [[], expected],
      );
    });
  });
});

describe("schema", () => {
  const insertDocument = `
    INSERT INTO documents (url, title, published_date, sections, content, content_hash, pipeline_version, estimated_input_tokens)
    VALUES ($1, 'Title', $2, '[]', 'text', 'hash', $3, 1)
    RETURNING id`;
  const insertChunk = `
    INSERT INTO chunks (document_id, ordinal, embedding_prefix, content, token_count, embedding)
    VALUES ($1, $2, 'Title: Title', 'text', 1, $3)`;
  const vector1024 = pgvector.toSql(Array.from({ length: 1024 }, () => 0.1));

  /** Migrated temp database, accessed through the application pool (pgvector and date parsers). */
  async function withSchema(fn: (client: pg.PoolClient) => Promise<void>) {
    await withTempDatabase(async (pool, url) => {
      await migrate(pool, migrationsDir);
      await pool.query(
        "INSERT INTO pipeline_versions (id, embedding_model, embedding_dimensions, description) VALUES ('test-v1', 'test-model', 1024, 'test')",
      );

      const appPool = createPool(url);
      const client = await appPool.connect();
      try {
        await fn(client);
      } finally {
        client.release();
        await appPool.end();
      }
    });
  }

  async function addDocument(client: pg.PoolClient, url: string) {
    const { rows } = await client.query<{ id: string }>(insertDocument, [
      url,
      "2025-01-01",
      "test-v1",
    ]);
    assert.ok(rows[0]);
    return rows[0].id;
  }

  it("stores a document with a 1024-dimension chunk and deletes the chunk with the document", async () => {
    await withSchema(async (client) => {
      const documentId = await addDocument(client, "https://example.com/post");
      await client.query(insertChunk, [documentId, 0, vector1024]);

      await client.query("DELETE FROM documents WHERE id = $1", [documentId]);
      const { rows } = await client.query("SELECT 1 FROM chunks");
      assert.equal(rows.length, 0);
    });
  });

  it("rejects an embedding with the wrong number of dimensions", async () => {
    await withSchema(async (client) => {
      const documentId = await addDocument(client, "https://example.com/post");
      await assert.rejects(
        client.query(insertChunk, [
          documentId,
          0,
          pgvector.toSql([0.1, 0.2, 0.3]),
        ]),
        /expected 1024 dimensions/,
      );
    });
  });

  it("rejects a document whose pipeline version is not registered", async () => {
    await withSchema(async (client) => {
      await assert.rejects(
        client.query(insertDocument, [
          "https://example.com/post",
          "2025-01-01",
          "unknown",
        ]),
        /violates foreign key constraint/,
      );
    });
  });

  it("keeps one document per URL", async () => {
    await withSchema(async (client) => {
      await addDocument(client, "https://example.com/post");
      await assert.rejects(
        addDocument(client, "https://example.com/post"),
        /documents_url_key/,
      );
    });
  });

  it("rejects a chunk without an embedding prefix or a token count", async () => {
    await withSchema(async (client) => {
      const documentId = await addDocument(client, "https://example.com/post");
      await assert.rejects(
        client.query(
          "INSERT INTO chunks (document_id, ordinal, content, token_count, embedding) VALUES ($1, 0, 'text', 1, $2)",
          [documentId, vector1024],
        ),
        /null value in column "embedding_prefix"/,
      );
      await assert.rejects(
        client.query(
          "INSERT INTO chunks (document_id, ordinal, embedding_prefix, content, embedding) VALUES ($1, 0, 'Title: Title', 'text', $2)",
          [documentId, vector1024],
        ),
        /null value in column "token_count"/,
      );
    });
  });

  it("rejects a chunk with a token count that is not positive", async () => {
    await withSchema(async (client) => {
      const documentId = await addDocument(client, "https://example.com/post");
      await assert.rejects(
        client.query(
          "INSERT INTO chunks (document_id, ordinal, embedding_prefix, content, token_count, embedding) VALUES ($1, 0, 'Title: Title', 'text', 0, $2)",
          [documentId, vector1024],
        ),
        /chunks_token_count_check/,
      );
    });
  });

  it("requires the estimated input tokens and allows null billed input tokens", async () => {
    await withSchema(async (client) => {
      await assert.rejects(
        client.query(
          "INSERT INTO documents (url, title, published_date, sections, content, content_hash, pipeline_version) VALUES ('https://example.com/post', 'Title', '2025-01-01', '[]', 'text', 'hash', 'test-v1')",
        ),
        /null value in column "estimated_input_tokens"/,
      );

      const documentId = await addDocument(client, "https://example.com/post");
      const { rows } = await client.query<{ embedding_input_tokens: unknown }>(
        "SELECT embedding_input_tokens FROM documents WHERE id = $1",
        [documentId],
      );
      assert.equal(rows[0]?.embedding_input_tokens, null);
    });
  });

  it("rejects negative input token counts", async () => {
    await withSchema(async (client) => {
      const documentId = await addDocument(client, "https://example.com/post");
      await assert.rejects(
        client.query(
          "UPDATE documents SET estimated_input_tokens = -1 WHERE id = $1",
          [documentId],
        ),
        /documents_estimated_input_tokens_check/,
      );
      await assert.rejects(
        client.query(
          "UPDATE documents SET embedding_input_tokens = -1 WHERE id = $1",
          [documentId],
        ),
        /documents_embedding_input_tokens_check/,
      );
    });
  });

  it("keeps one chunk per position within a document", async () => {
    await withSchema(async (client) => {
      const documentId = await addDocument(client, "https://example.com/post");
      await client.query(insertChunk, [documentId, 0, vector1024]);
      await assert.rejects(
        client.query(insertChunk, [documentId, 0, vector1024]),
        /chunks_document_id_ordinal_key/,
      );
    });
  });

  it("returns a date as the same 'YYYY-MM-DD' string it was written as", async () => {
    await withSchema(async (client) => {
      // A UTC-midnight Date, as extract-page produces, written the recommended way
      const publishDate = new Date(Date.UTC(2025, 10, 18));
      await client.query(insertDocument, [
        "https://example.com/post",
        publishDate.toISOString().slice(0, 10),
        "test-v1",
      ]);

      const { rows } = await client.query<{ published_date: unknown }>(
        "SELECT published_date FROM documents",
      );
      assert.equal(rows[0]?.published_date, "2025-11-18");
    });
  });
});
