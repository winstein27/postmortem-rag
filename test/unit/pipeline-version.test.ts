import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHUNKING } from "../../src/ingest/chunk-page.js";
import { currentPipelineVersion } from "../../src/ingest/pipeline-version.js";

describe("currentPipelineVersion", () => {
  it("names the chunking version, the model, and the dimensions", () => {
    const version = currentPipelineVersion({
      model: "voyage-4-large",
      dimensions: 1024,
    });

    assert.deepEqual(version, {
      id: "chunk-v1+voyage-4-large@1024",
      embeddingModel: "voyage-4-large",
      embeddingDimensions: 1024,
      description: CHUNKING.description,
    });
  });

  it("changes the id when the model or the dimensions change", () => {
    assert.equal(
      currentPipelineVersion({ model: "other-model", dimensions: 512 }).id,
      "chunk-v1+other-model@512",
    );
  });
});
