// Requires `npm run infra:up` (Postgres + pgvector on localhost:5432).
// Each test runs in a fresh, migrated database, so it never touches the development data.
import assert from "node:assert/strict";
import { after, describe, it, mock } from "node:test";
import type pg from "pg";
import { env } from "../../src/config/env.js";
import {
  PostgresDocumentStore,
  type StoredChunk,
  type StoredDocument,
} from "../../src/db/document-store.js";
import {
  PipelineVersionMismatchError,
  registerPipelineVersion,
} from "../../src/db/pipeline-versions.js";
import { createPool } from "../../src/db/pool.js";
import type { PipelineVersion } from "../../src/ingest/pipeline-version.js";
import { withMigratedDatabase } from "./migrated-database.js";

const adminPool = createPool(env.DATABASE_URL);
after(() => adminPool.end());

const withDatabase = (fn: (pool: pg.Pool) => Promise<void>) =>
  withMigratedDatabase(adminPool, fn);

const version: PipelineVersion = {
  id: "test-v1+test-model@1024",
  embeddingModel: "test-model",
  embeddingDimensions: 1024,
  description: "test rules",
};

/** A 1024-dimension vector filled with `value`. */
const vector = (value: number) => Array.from({ length: 1024 }, () => value);

// Synthetic data only.
function document(overrides: Partial<StoredDocument> = {}): StoredDocument {
  return {
    url: "https://blog.example.com/widget-outage",
    title: "Widget outage on March 3, 2025",
    incidentDate: "2025-03-03",
    publishDate: "2025-03-04",
    sections: [{ title: "Cause", content: "A widget failed." }],
    content: "Cause\n\nA widget failed.",
    contentHash: "hash-1",
    pipelineVersion: version.id,
    estimatedInputTokens: 20,
    embeddingInputTokens: 15,
    ...overrides,
  };
}

function chunk(ordinal: number, content: string): StoredChunk {
  return {
    ordinal,
    sectionTitle: "Cause",
    embeddingPrefix: "Title: Widget outage on March 3, 2025\nSection: Cause",
    content,
    tokenCount: 5,
    embedding: vector(ordinal / 10),
  };
}

async function storedChunks(pool: pg.Pool) {
  const { rows } = await pool.query<{
    ordinal: number;
    content: string;
    embedding: number[];
  }>("SELECT ordinal, content, embedding FROM chunks ORDER BY ordinal");
  return rows;
}

async function storedDocument(pool: pg.Pool) {
  const { rows } = await pool.query<{
    id: string;
    content_hash: string;
    incident_date: string | null;
    published_date: string;
    estimated_input_tokens: number;
    embedding_input_tokens: number | null;
    created_at: Date;
    updated_at: Date;
  }>("SELECT * FROM documents");
  assert.equal(rows.length, 1);
  assert.ok(rows[0]);
  return rows[0];
}

describe("registerPipelineVersion", () => {
  it("stores a new version", async () => {
    await withDatabase(async (pool) => {
      await registerPipelineVersion(pool, version);

      const { rows } = await pool.query("SELECT * FROM pipeline_versions");
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, version.id);
      assert.equal(rows[0].embedding_model, "test-model");
      assert.equal(rows[0].embedding_dimensions, 1024);
      assert.equal(rows[0].description, "test rules");
    });
  });

  it("does nothing when the same version is registered again", async () => {
    await withDatabase(async (pool) => {
      await registerPipelineVersion(pool, version);
      await registerPipelineVersion(pool, version);

      const { rows } = await pool.query("SELECT 1 FROM pipeline_versions");
      assert.equal(rows.length, 1);
    });
  });

  it("accepts a different description with a warning, keeping the stored one", async () => {
    await withDatabase(async (pool) => {
      const warn = mock.method(console, "warn", () => {});
      await registerPipelineVersion(pool, version);
      assert.equal(warn.mock.callCount(), 0);

      await registerPipelineVersion(pool, {
        ...version,
        description: "reworded",
      });

      const { rows } = await pool.query(
        "SELECT description FROM pipeline_versions",
      );
      assert.equal(rows[0].description, "test rules");
      assert.equal(warn.mock.callCount(), 1);
      warn.mock.restore();
    });
  });

  for (const [name, change] of [
    ["model", { embeddingModel: "other-model" }],
    ["dimensions", { embeddingDimensions: 512 }],
  ] as const) {
    it(`fails when the stored ${name} differ`, async () => {
      await withDatabase(async (pool) => {
        await registerPipelineVersion(pool, version);

        await assert.rejects(
          registerPipelineVersion(pool, { ...version, ...change }),
          PipelineVersionMismatchError,
        );
      });
    });
  }
});

describe("PostgresDocumentStore", () => {
  /** Migrated database with the test version registered, and a store over it. */
  const withStore = (
    fn: (store: PostgresDocumentStore, pool: pg.Pool) => Promise<void>,
  ) =>
    withDatabase(async (pool) => {
      await registerPipelineVersion(pool, version);
      await fn(new PostgresDocumentStore(pool), pool);
    });

  it("finds no state for a new URL", async () => {
    await withStore(async (store) => {
      assert.equal(await store.findState(document().url), undefined);
    });
  });

  it("stores a new document with its chunks and finds its state", async () => {
    await withStore(async (store, pool) => {
      const result = await store.replace(document(), [
        chunk(0, "first"),
        chunk(1, "second"),
      ]);

      assert.equal(result, "replaced");
      assert.deepEqual(await store.findState(document().url), {
        contentHash: "hash-1",
        pipelineVersion: version.id,
      });

      const stored = await storedDocument(pool);
      assert.equal(stored.incident_date, "2025-03-03");
      assert.equal(stored.published_date, "2025-03-04");
      assert.equal(stored.estimated_input_tokens, 20);
      assert.equal(stored.embedding_input_tokens, 15);

      const chunks = await storedChunks(pool);
      assert.deepEqual(
        chunks.map((c) => [c.ordinal, c.content]),
        [
          [0, "first"],
          [1, "second"],
        ],
      );
      assert.equal(chunks[1]?.embedding.length, 1024);
      assert.ok(Math.abs((chunks[1]?.embedding[0] ?? 0) - 0.1) < 1e-6);
    });
  });

  it("stores a document without an incident date or billed tokens", async () => {
    await withStore(async (store, pool) => {
      await store.replace(
        document({ incidentDate: null, embeddingInputTokens: null }),
        [chunk(0, "first")],
      );

      const stored = await storedDocument(pool);
      assert.equal(stored.incident_date, null);
      assert.equal(stored.embedding_input_tokens, null);
    });
  });

  it("replaces every chunk when the hash changes, keeping the document's id and creation time", async () => {
    await withStore(async (store, pool) => {
      await store.replace(document(), [
        chunk(0, "old first"),
        chunk(1, "old second"),
        chunk(2, "old third"),
      ]);
      const before = await storedDocument(pool);

      const result = await store.replace(
        document({ contentHash: "hash-2", estimatedInputTokens: 30 }),
        [chunk(0, "new first")],
      );

      assert.equal(result, "replaced");
      const after = await storedDocument(pool);
      assert.equal(after.id, before.id);
      assert.deepEqual(after.created_at, before.created_at);
      assert.ok(after.updated_at > before.updated_at);
      assert.equal(after.content_hash, "hash-2");
      assert.equal(after.estimated_input_tokens, 30);
      assert.deepEqual(
        (await storedChunks(pool)).map((c) => [c.ordinal, c.content]),
        [[0, "new first"]],
      );
    });
  });

  it("replaces the chunks when only the pipeline version changes", async () => {
    await withStore(async (store, pool) => {
      const next = { ...version, id: "test-v2+test-model@1024" };
      await registerPipelineVersion(pool, next);
      await store.replace(document(), [chunk(0, "old")]);

      const result = await store.replace(
        document({ pipelineVersion: next.id }),
        [chunk(0, "new")],
      );

      assert.equal(result, "replaced");
      assert.deepEqual(
        (await storedChunks(pool)).map((c) => c.content),
        ["new"],
      );
    });
  });

  it("changes nothing when the hash and the version are the same", async () => {
    await withStore(async (store, pool) => {
      await store.replace(document(), [chunk(0, "first")]);
      const before = await storedDocument(pool);

      const result = await store.replace(document({ title: "Other title" }), [
        chunk(0, "other"),
      ]);

      assert.equal(result, "unchanged");
      const after = await storedDocument(pool);
      assert.deepEqual(after, before);
      assert.deepEqual(
        (await storedChunks(pool)).map((c) => c.content),
        ["first"],
      );
    });
  });

  it("rolls everything back when a chunk fails, keeping the previous document and chunks", async () => {
    await withStore(async (store, pool) => {
      await store.replace(document(), [chunk(0, "old")]);
      const before = await storedDocument(pool);

      await assert.rejects(
        store.replace(document({ contentHash: "hash-2" }), [
          chunk(0, "new"),
          { ...chunk(1, "bad"), embedding: [0.1, 0.2] },
        ]),
        /expected 1024 dimensions/,
      );

      assert.deepEqual(await storedDocument(pool), before);
      assert.deepEqual(
        (await storedChunks(pool)).map((c) => c.content),
        ["old"],
      );
    });
  });

  it("keeps one set of chunks when the same document is stored twice at once", async () => {
    await withStore(async (store, pool) => {
      const chunks = [chunk(0, "first"), chunk(1, "second")];

      const results = await Promise.all([
        store.replace(document(), chunks),
        store.replace(document(), chunks),
      ]);

      assert.deepEqual(results.toSorted(), ["replaced", "unchanged"]);
      assert.deepEqual(
        (await storedChunks(pool)).map((c) => c.content),
        ["first", "second"],
      );
    });
  });
});
