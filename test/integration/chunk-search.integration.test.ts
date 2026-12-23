// Requires `npm run infra:up` (Postgres + pgvector on localhost:5432).
// Each test runs in a fresh, migrated database, so it never touches the development data.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import type pg from "pg";
import { env } from "../../src/config/env.js";
import { PostgresChunkSearch } from "../../src/db/chunk-search.js";
import {
  PostgresDocumentStore,
  type StoredChunk,
  type StoredDocument,
} from "../../src/db/document-store.js";
import { registerPipelineVersion } from "../../src/db/pipeline-versions.js";
import { createPool } from "../../src/db/pool.js";
import type { PipelineVersion } from "../../src/ingest/pipeline-version.js";
import { withMigratedDatabase } from "./migrated-database.js";

const adminPool = createPool(env.DATABASE_URL);
after(() => adminPool.end());

const version: PipelineVersion = {
  id: "test-v1+test-model@1024",
  embeddingModel: "test-model",
  embeddingDimensions: 1024,
  description: "test rules",
};
const otherVersion = { ...version, id: "test-v2+test-model@1024" };

/** A 1024-dimension vector that starts with `values` and is zero elsewhere. */
const vector = (...values: number[]) =>
  Array.from({ length: 1024 }, (_, i) => values[i] ?? 0);

/** The embedded question in every test. */
const question = vector(1);

// Synthetic data only.
function document(
  name: string,
  overrides: Partial<StoredDocument> = {},
): StoredDocument {
  return {
    url: `https://blog.example.com/${name}`,
    title: `Outage ${name}`,
    incidentDate: "2025-03-03",
    publishDate: "2025-03-04",
    sections: [{ title: "Cause", content: "A widget failed." }],
    content: "Cause\n\nA widget failed.",
    contentHash: `hash-${name}`,
    pipelineVersion: version.id,
    estimatedInputTokens: 20,
    embeddingInputTokens: 15,
    ...overrides,
  };
}

function chunk(
  ordinal: number,
  content: string,
  embedding: number[],
): StoredChunk {
  return {
    ordinal,
    sectionTitle: "Cause",
    embeddingPrefix: "Title: Outage\nSection: Cause",
    content,
    tokenCount: 5,
    embedding,
  };
}

/** Migrated database with both test versions registered, a store, and a search. */
const withSearch = (
  fn: (
    search: PostgresChunkSearch,
    store: PostgresDocumentStore,
    pool: pg.Pool,
  ) => Promise<void>,
) =>
  withMigratedDatabase(adminPool, async (pool) => {
    await registerPipelineVersion(pool, version);
    await registerPipelineVersion(pool, otherVersion);
    await fn(
      new PostgresChunkSearch(pool),
      new PostgresDocumentStore(pool),
      pool,
    );
  });

describe("PostgresChunkSearch", () => {
  it("returns the nearest chunks first, with their cosine distance", async () => {
    await withSearch(async (search, store) => {
      await store.replace(document("a"), [
        chunk(0, "orthogonal", vector(0, 1)),
        chunk(1, "same direction", vector(1)),
      ]);
      await store.replace(document("b"), [
        chunk(0, "opposite", vector(-1)),
        chunk(1, "between", vector(1, 1)),
      ]);

      const found = await search.nearest(question, version.id, 5);

      assert.deepEqual(
        found.map((c) => c.content),
        ["same direction", "between", "orthogonal", "opposite"],
      );
      const expected = [0, 1 - Math.SQRT1_2, 1, 2];
      found.forEach((c, i) => {
        assert.ok(Math.abs(c.distance - expected[i]!) < 1e-6);
      });
    });
  });

  it("compares direction, not length", async () => {
    await withSearch(async (search, store) => {
      await store.replace(document("a"), [
        // Closer to the question by Euclidean distance, but in another direction.
        chunk(0, "short, other direction", vector(0.5, 0.5)),
        chunk(1, "long, same direction", vector(100)),
      ]);

      const [first] = await search.nearest(question, version.id, 1);

      assert.equal(first?.content, "long, same direction");
    });
  });

  it("returns at most `limit` chunks, all from one document when they are the nearest", async () => {
    await withSearch(async (search, store) => {
      await store.replace(document("far"), [chunk(0, "far", vector(0, 1))]);
      await store.replace(
        document("near"),
        Array.from({ length: 6 }, (_, i) =>
          chunk(i, `near ${i}`, vector(1, i / 100)),
        ),
      );

      const found = await search.nearest(question, version.id, 5);

      assert.deepEqual(
        found.map((c) => c.content),
        ["near 0", "near 1", "near 2", "near 3", "near 4"],
      );
    });
  });

  it("returns fewer than `limit` when there are fewer chunks", async () => {
    await withSearch(async (search, store) => {
      await store.replace(document("a"), [chunk(0, "only", vector(1))]);

      assert.equal((await search.nearest(question, version.id, 5)).length, 1);
    });
  });

  it("ignores documents of another pipeline version, even when nearer", async () => {
    await withSearch(async (search, store) => {
      await store.replace(document("old", { pipelineVersion: version.id }), [
        chunk(0, "old, nearest", vector(1)),
      ]);
      await store.replace(
        document("new", { pipelineVersion: otherVersion.id }),
        [chunk(0, "new", vector(1, 1))],
      );

      const found = await search.nearest(question, otherVersion.id, 5);

      assert.deepEqual(
        found.map((c) => c.content),
        ["new"],
      );
    });
  });

  it("returns nothing when the version has no documents", async () => {
    await withSearch(async (search, store) => {
      await store.replace(document("a"), [chunk(0, "first", vector(1))]);

      assert.deepEqual(await search.nearest(question, otherVersion.id, 5), []);
    });
  });

  it("orders equal distances by chunk id", async () => {
    await withSearch(async (search, store, pool) => {
      await store.replace(
        document("a"),
        Array.from({ length: 4 }, (_, i) => chunk(i, `tie ${i}`, vector(1))),
      );
      // An update moves the row to the end of the table, so a scan alone no
      // longer returns the chunks in id order.
      await pool.query(
        "UPDATE chunks SET token_count = 6 WHERE content = 'tie 0'",
      );

      const found = await search.nearest(question, version.id, 3);

      assert.deepEqual(
        found.map((c) => c.content),
        ["tie 0", "tie 1", "tie 2"],
      );
    });
  });

  it("returns the chunk with its document's fields, dates as strings", async () => {
    await withSearch(async (search, store, pool) => {
      // Stored first, so the ids of the document and the chunk below differ.
      await store.replace(
        document("other", { pipelineVersion: otherVersion.id }),
        [chunk(0, "x", vector(1)), chunk(1, "y", vector(1))],
      );
      await store.replace(document("a"), [chunk(3, "text", vector(1))]);
      const { rows } = await pool.query<{ id: string; document_id: string }>(
        "SELECT id, document_id FROM chunks WHERE content = 'text'",
      );
      assert.notEqual(rows[0]?.id, rows[0]?.document_id);

      assert.deepEqual(await search.nearest(question, version.id, 5), [
        {
          chunkId: rows[0]?.id,
          url: "https://blog.example.com/a",
          title: "Outage a",
          incidentDate: "2025-03-03",
          publishedDate: "2025-03-04",
          ordinal: 3,
          sectionTitle: "Cause",
          content: "text",
          distance: 0,
        },
      ]);
    });
  });

  it("returns null for a missing incident date and section title", async () => {
    await withSearch(async (search, store) => {
      await store.replace(document("a", { incidentDate: null }), [
        { ...chunk(0, "intro", vector(1)), sectionTitle: null },
      ]);

      const [found] = await search.nearest(question, version.id, 5);

      assert.equal(found?.incidentDate, null);
      assert.equal(found?.sectionTitle, null);
    });
  });

  it("rejects an embedding with the wrong number of dimensions", async () => {
    await withSearch(async (search, store) => {
      await store.replace(document("a"), [chunk(0, "first", vector(1))]);

      await assert.rejects(
        search.nearest([0.1, 0.2], version.id, 5),
        /different vector dimensions/,
      );
    });
  });
});
