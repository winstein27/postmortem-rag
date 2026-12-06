import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  embedTexts,
  InvalidEmbeddingsError,
} from "../../src/embeddings/embeddings-provider.js";
import {
  FakeEmbeddingsProvider,
  fakeVector,
} from "../fakes/fake-embeddings-provider.js";

describe("embedTexts", () => {
  it("returns one vector per text, in input order", async () => {
    const provider = new FakeEmbeddingsProvider({ dimensions: 4 });

    const { vectors } = await embedTexts(
      provider,
      ["alpha", "beta"],
      "document",
    );

    assert.deepEqual(vectors, [fakeVector("alpha", 4), fakeVector("beta", 4)]);
  });

  it("returns the input tokens the provider reports", async () => {
    const provider = new FakeEmbeddingsProvider();
    provider.inputTokens = 42;

    const { inputTokens } = await embedTexts(provider, ["a"], "document");

    assert.equal(inputTokens, 42);
  });

  it("keeps the input tokens undefined when the provider does not report them", async () => {
    const provider = new FakeEmbeddingsProvider();

    const { inputTokens } = await embedTexts(provider, ["a"], "document");

    assert.equal(inputTokens, undefined);
  });

  it("passes the texts and the purpose to the provider unchanged", async () => {
    const provider = new FakeEmbeddingsProvider();

    await embedTexts(provider, ["a question"], "query");

    assert.deepEqual(provider.calls, [
      { texts: ["a question"], purpose: "query" },
    ]);
  });

  it("returns no vectors and 0 tokens for an empty list, without calling the provider", async () => {
    const provider = new FakeEmbeddingsProvider();

    const embeddings = await embedTexts(provider, [], "document");

    assert.deepEqual(embeddings, { vectors: [], inputTokens: 0 });
    assert.equal(provider.calls.length, 0);
  });

  it("rejects fewer vectors than texts", async () => {
    const provider = new FakeEmbeddingsProvider({ dimensions: 2 });
    provider.respond = async () => [[0, 0]];

    await assert.rejects(
      embedTexts(provider, ["a", "b"], "document"),
      (err: unknown) =>
        err instanceof InvalidEmbeddingsError &&
        err.message.includes("1 vectors for 2 texts"),
    );
  });

  it("rejects more vectors than texts", async () => {
    const provider = new FakeEmbeddingsProvider({ dimensions: 2 });
    provider.respond = async () => [
      [0, 0],
      [0, 0],
    ];

    await assert.rejects(
      embedTexts(provider, ["a"], "document"),
      (err: unknown) =>
        err instanceof InvalidEmbeddingsError &&
        err.message.includes("2 vectors for 1 texts"),
    );
  });

  it("rejects a vector with the wrong dimensions, naming its position", async () => {
    const provider = new FakeEmbeddingsProvider({ dimensions: 3 });
    provider.respond = async () => [
      [0, 0, 0],
      [0, 0],
    ];

    await assert.rejects(
      embedTexts(provider, ["a", "b"], "document"),
      (err: unknown) =>
        err instanceof InvalidEmbeddingsError &&
        err.message.includes("vector 1 has 2 dimensions, expected 3"),
    );
  });

  for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`rejects a vector containing ${value}`, async () => {
      const provider = new FakeEmbeddingsProvider({ dimensions: 2 });
      provider.respond = async () => [[0, value]];

      await assert.rejects(
        embedTexts(provider, ["a"], "document"),
        (err: unknown) =>
          err instanceof InvalidEmbeddingsError &&
          err.message.includes("vector 0 has a non-finite value at 1"),
      );
    });
  }

  it("rethrows a provider error as the same instance", async () => {
    const provider = new FakeEmbeddingsProvider();
    const failure = new Error("request timed out");
    provider.respond = async () => {
      throw failure;
    };

    await assert.rejects(
      embedTexts(provider, ["a"], "document"),
      (err: unknown) => err === failure,
    );
  });
});

describe("FakeEmbeddingsProvider", () => {
  it("gives the same vector for the same text and different vectors otherwise", async () => {
    const provider = new FakeEmbeddingsProvider({ dimensions: 8 });

    const {
      vectors: [first, again, other],
    } = await provider.embed(["same", "same", "different"], "document");

    assert.deepEqual(first, again);
    assert.notDeepEqual(first, other);
  });

  it("returns vectors of the configured dimensions, beyond one hash", async () => {
    const provider = new FakeEmbeddingsProvider({ dimensions: 1024 });

    const {
      vectors: [vector],
    } = await provider.embed(["text"], "document");

    assert.equal(vector?.length, 1024);
  });
});
