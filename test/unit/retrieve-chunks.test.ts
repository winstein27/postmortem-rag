import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RetrievedChunk } from "../../src/db/chunk-search.js";
import { InvalidEmbeddingsError } from "../../src/embeddings/embeddings-provider.js";
import { currentPipelineVersion } from "../../src/ingest/pipeline-version.js";
import { retrieveChunks } from "../../src/retrieval/retrieve-chunks.js";
import { FakeChunkSearch } from "../fakes/fake-chunk-search.js";
import {
  FakeEmbeddingsProvider,
  fakeVector,
} from "../fakes/fake-embeddings-provider.js";

const QUESTION = "What caused the widget outage?";

function setup() {
  const search = new FakeChunkSearch();
  const provider = new FakeEmbeddingsProvider();
  const pipelineVersion = currentPipelineVersion(provider);
  return { search, provider, pipelineVersion };
}

function retrieved(chunkId: string, distance: number): RetrievedChunk {
  return {
    chunkId,
    url: "https://blog.example.com/widget-outage",
    title: "Widget outage",
    incidentDate: null,
    publishedDate: "2025-03-04",
    ordinal: 0,
    sectionTitle: "Cause",
    content: "A widget failed.",
    distance,
  };
}

describe("retrieveChunks", () => {
  it("embeds the question once, as a query", async () => {
    const deps = setup();

    await retrieveChunks(QUESTION, deps);

    assert.deepEqual(deps.provider.calls, [
      { texts: [QUESTION], purpose: "query" },
    ]);
  });

  it("searches the current pipeline version for the 5 nearest chunks", async () => {
    const deps = setup();

    await retrieveChunks(QUESTION, deps);

    assert.deepEqual(deps.search.calls, [
      {
        embedding: fakeVector(QUESTION, deps.provider.dimensions),
        pipelineVersion: deps.pipelineVersion.id,
        limit: 5,
      },
    ]);
  });

  it("returns the chunks in the order of the search", async () => {
    const deps = setup();
    deps.search.result = [retrieved("7", 0.1), retrieved("2", 0.3)];

    assert.deepEqual(await retrieveChunks(QUESTION, deps), deps.search.result);
  });

  it("rethrows an embeddings error without searching", async () => {
    const deps = setup();
    const error = new Error("timeout");
    deps.provider.respond = () => Promise.reject(error);

    await assert.rejects(retrieveChunks(QUESTION, deps), error);
    assert.equal(deps.search.calls.length, 0);
  });

  it("rejects an invalid vector without searching", async () => {
    const deps = setup();
    deps.provider.respond = () => Promise.resolve([[1, 2]]);

    await assert.rejects(
      retrieveChunks(QUESTION, deps),
      InvalidEmbeddingsError,
    );
    assert.equal(deps.search.calls.length, 0);
  });

  it("rethrows a search error unchanged", async () => {
    const deps = setup();
    deps.search.error = new Error("connection refused");

    await assert.rejects(retrieveChunks(QUESTION, deps), deps.search.error);
  });
});
