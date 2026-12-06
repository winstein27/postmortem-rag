import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { embeddingInput } from "../../src/ingest/chunk-page.js";
import { contentHash } from "../../src/ingest/content-hash.js";
import { estimateTokens } from "../../src/ingest/estimate-tokens.js";
import type { ExtractedPage } from "../../src/ingest/extracted-page.js";
import { ingestDocument } from "../../src/ingest/ingest-document.js";
import { currentPipelineVersion } from "../../src/ingest/pipeline-version.js";
import { FakeDocumentStore } from "../fakes/fake-document-store.js";
import {
  FakeEmbeddingsProvider,
  fakeVector,
} from "../fakes/fake-embeddings-provider.js";

const URL = "https://blog.example.com/widget-outage";

// Synthetic page, no real postmortem text. Two sections over 100 estimated tokens
// (400 characters), so chunk-v1 keeps them as two chunks.
const page: ExtractedPage = {
  title: "Widget outage on March 3, 2025",
  incidentDate: new Date(Date.UTC(2025, 2, 3)),
  publishDate: new Date(Date.UTC(2025, 2, 4)),
  sections: [
    { title: "Impact", content: "Widgets were slow. ".repeat(25) },
    { title: "Cause", content: "A widget failed. ".repeat(25) },
  ],
  content: "unused",
};

function setup() {
  const store = new FakeDocumentStore();
  const provider = new FakeEmbeddingsProvider({ dimensions: 4 });
  provider.inputTokens = 77;
  const pipelineVersion = currentPipelineVersion(provider);
  return {
    store,
    provider,
    pipelineVersion,
    deps: { store, provider, pipelineVersion },
  };
}

describe("ingestDocument", () => {
  it("stores a new document with one embedded chunk per section", async () => {
    const { store, provider, pipelineVersion, deps } = setup();

    const outcome = await ingestDocument(URL, page, deps);

    assert.deepEqual(store.lookedUp, [URL]);
    assert.equal(provider.calls.length, 1);
    assert.equal(provider.calls[0]?.purpose, "document");
    assert.equal(store.replaced.length, 1);
    const { document, chunks } = store.replaced[0]!;

    const texts = chunks.map(embeddingInput);
    const estimated = texts.reduce(
      (sum, text) => sum + estimateTokens(text),
      0,
    );
    assert.deepEqual(document, {
      url: URL,
      title: page.title,
      incidentDate: "2025-03-03",
      publishDate: "2025-03-04",
      sections: page.sections,
      content: page.content,
      contentHash: contentHash(page),
      pipelineVersion: pipelineVersion.id,
      estimatedInputTokens: estimated,
      embeddingInputTokens: 77,
    });

    assert.deepEqual(
      chunks.map((c) => [c.ordinal, c.sectionTitle]),
      [
        [0, "Impact"],
        [1, "Cause"],
      ],
    );
    assert.deepEqual(provider.calls[0]?.texts, texts);
    for (const c of chunks) {
      assert.deepEqual(c.embedding, fakeVector(embeddingInput(c), 4));
      assert.equal(c.tokenCount, estimateTokens(c.content));
      assert.ok(c.embeddingPrefix.startsWith(`Title: ${page.title}`));
    }

    assert.deepEqual(outcome, {
      status: "stored",
      chunks: 2,
      estimatedInputTokens: estimated,
      embeddingInputTokens: 77,
    });
  });

  it("stores null billed tokens when the provider does not report them", async () => {
    const { store, provider, deps } = setup();
    provider.inputTokens = undefined;

    await ingestDocument(URL, page, deps);

    assert.equal(store.replaced[0]?.document.embeddingInputTokens, null);
  });

  it("stores a null incident date when the title has none", async () => {
    const { store, deps } = setup();

    await ingestDocument(URL, { ...page, incidentDate: undefined }, deps);

    assert.equal(store.replaced[0]?.document.incidentDate, null);
  });

  it("skips a document with the same hash and pipeline version, without calling the provider", async () => {
    const { store, provider, pipelineVersion, deps } = setup();
    store.state = {
      contentHash: contentHash(page),
      pipelineVersion: pipelineVersion.id,
    };

    const outcome = await ingestDocument(URL, page, deps);

    assert.deepEqual(outcome, { status: "unchanged" });
    assert.equal(provider.calls.length, 0);
    assert.equal(store.replaced.length, 0);
  });

  it("re-embeds a document stored with another pipeline version", async () => {
    const { store, provider, deps } = setup();
    store.state = {
      contentHash: contentHash(page),
      pipelineVersion: "chunk-v0+old-model@1024",
    };

    const outcome = await ingestDocument(URL, page, deps);

    assert.equal(outcome.status, "stored");
    assert.equal(provider.calls.length, 1);
    assert.equal(store.replaced.length, 1);
  });

  it("re-embeds a document whose content changed", async () => {
    const { store, provider, pipelineVersion, deps } = setup();
    store.state = {
      contentHash: "an older hash",
      pipelineVersion: pipelineVersion.id,
    };

    const outcome = await ingestDocument(URL, page, deps);

    assert.equal(outcome.status, "stored");
    assert.equal(provider.calls.length, 1);
    assert.equal(store.replaced.length, 1);
  });

  it("propagates a provider error and stores nothing", async () => {
    const { store, provider, deps } = setup();
    const failure = new Error("request timed out");
    provider.respond = async () => {
      throw failure;
    };

    await assert.rejects(
      ingestDocument(URL, page, deps),
      (err: unknown) => err === failure,
    );
    assert.equal(store.replaced.length, 0);
  });

  it("fails on a page with no chunks, without calling the provider", async () => {
    const { store, provider, deps } = setup();
    const blank = { ...page, sections: [{ title: "Empty", content: "  \n " }] };

    await assert.rejects(ingestDocument(URL, blank, deps), /no chunks/);
    assert.equal(provider.calls.length, 0);
    assert.equal(store.replaced.length, 0);
  });

  it("reports unchanged when another delivery stored the document first", async () => {
    const { store, deps } = setup();
    store.replaceResult = "unchanged";

    const outcome = await ingestDocument(URL, page, deps);

    assert.deepEqual(outcome, { status: "unchanged" });
  });
});
