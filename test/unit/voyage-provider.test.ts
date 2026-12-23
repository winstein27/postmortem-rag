import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EmbedRequest, EmbedResponse } from "voyageai";
import { InvalidEmbeddingsError } from "../../src/embeddings/embeddings-provider.js";
import {
  VOYAGE_EMBEDDINGS,
  VoyageEmbeddingsProvider,
  type VoyageClient,
  type VoyageRequestOptions,
} from "../../src/embeddings/voyage-provider.js";

/** A vector that says which text it belongs to, so order checks are readable. */
const vectorFor = (text: string) => [text.length, text.charCodeAt(0)];

/** Answers each text in order with `vectorFor`, and `tokens` total tokens (null: no usage). */
function answer(texts: string[], tokens: number | null = 10) {
  const response: EmbedResponse = {
    data: texts.map((text, index) => ({ embedding: vectorFor(text), index })),
  };
  if (tokens !== null) response.usage = { totalTokens: tokens };
  return response;
}

/**
 * Fake VoyageClient: records every request and its options. `respond` builds the
 * answer from the request; by default every text gets its vector in order.
 */
function fakeClient(
  respond: (texts: string[]) => EmbedResponse | Promise<EmbedResponse> = (
    texts,
  ) => answer(texts),
) {
  const calls: { request: EmbedRequest; options?: VoyageRequestOptions }[] = [];
  const client: VoyageClient = {
    async embed(request, options) {
      calls.push(options ? { request, options } : { request });
      return respond(request.input as string[]);
    },
  };
  return { client, calls };
}

describe("VoyageEmbeddingsProvider", () => {
  it("reports the model and dimensions of the pipeline version", () => {
    const provider = new VoyageEmbeddingsProvider(fakeClient().client);

    assert.equal(provider.model, "voyage-4-large");
    assert.equal(provider.dimensions, 1024);
  });

  it("sends the model, purpose, dimensions, no truncation, and the time limits", async () => {
    const { client, calls } = fakeClient();
    const provider = new VoyageEmbeddingsProvider(client);

    await provider.embed(["a question"], "query");

    assert.deepEqual(calls, [
      {
        request: {
          input: ["a question"],
          model: VOYAGE_EMBEDDINGS.model,
          inputType: "query",
          outputDimension: VOYAGE_EMBEDDINGS.dimensions,
          truncation: false,
        },
        options: { timeoutInSeconds: 30, maxRetries: 0 },
      },
    ]);
  });

  it("uses the given timeout", async () => {
    const { client, calls } = fakeClient();
    const provider = new VoyageEmbeddingsProvider(client, {
      timeoutSeconds: 10,
    });

    await provider.embed(["a question"], "query");

    assert.deepEqual(calls[0]?.options, {
      timeoutInSeconds: 10,
      maxRetries: 0,
    });
  });

  it("returns the vectors in input order when the response is shuffled", async () => {
    const { client } = fakeClient((texts) => ({
      data: texts
        .map((text, index) => ({ embedding: vectorFor(text), index }))
        .reverse(),
      usage: { totalTokens: 5 },
    }));
    const provider = new VoyageEmbeddingsProvider(client);

    const { vectors } = await provider.embed(["a", "bb", "ccc"], "document");

    assert.deepEqual(vectors, [
      vectorFor("a"),
      vectorFor("bb"),
      vectorFor("ccc"),
    ]);
  });

  it("returns the billed tokens", async () => {
    const { client } = fakeClient((texts) => answer(texts, 42));
    const provider = new VoyageEmbeddingsProvider(client);

    const { inputTokens } = await provider.embed(["a"], "document");

    assert.equal(inputTokens, 42);
  });

  it("returns undefined tokens when the response has no usage", async () => {
    const { client } = fakeClient((texts) => answer(texts, null));
    const provider = new VoyageEmbeddingsProvider(client);

    const { inputTokens } = await provider.embed(["a"], "document");

    assert.equal(inputTokens, undefined);
  });

  const invalidResponses: [string, (texts: string[]) => EmbedResponse][] = [
    ["has no data", () => ({ usage: { totalTokens: 1 } })],
    ["has an item without an embedding", () => ({ data: [{ index: 0 }] })],
    ["has an item without an index", () => ({ data: [{ embedding: [1, 2] }] })],
    [
      "repeats an index",
      () => ({
        data: [
          { embedding: [1, 2], index: 0 },
          { embedding: [3, 4], index: 0 },
        ],
      }),
    ],
    [
      "has an index out of range",
      () => ({
        data: [
          { embedding: [1, 2], index: 0 },
          { embedding: [3, 4], index: 2 },
        ],
      }),
    ],
    ["misses a text", () => ({ data: [{ embedding: [1, 2], index: 0 }] })],
  ];

  for (const [name, respond] of invalidResponses) {
    it(`rejects a response that ${name}`, async () => {
      const provider = new VoyageEmbeddingsProvider(fakeClient(respond).client);

      await assert.rejects(
        provider.embed(["a", "b"], "document"),
        InvalidEmbeddingsError,
      );
    });
  }

  it("splits more than 1,000 texts into requests of 1,000, in order, summing the tokens", async () => {
    const { client, calls } = fakeClient((texts) =>
      answer(texts, texts.length),
    );
    const provider = new VoyageEmbeddingsProvider(client);
    const texts = Array.from({ length: 1001 }, (_, i) => `text ${i}`);

    const { vectors, inputTokens } = await provider.embed(texts, "document");

    assert.deepEqual(
      calls.map((call) => (call.request.input as string[]).length),
      [1000, 1],
    );
    assert.deepEqual(vectors, texts.map(vectorFor));
    assert.equal(inputTokens, 1001);
  });

  it("splits by the estimated token budget and sends a text over the budget alone", async () => {
    const { client, calls } = fakeClient();
    // Budget of 2 estimated tokens (8 characters).
    const provider = new VoyageEmbeddingsProvider(client, {
      maxTokensPerRequest: 2,
    });
    const texts = ["aaaa", "bbbb", "cccc", "a text over the budget", "dddd"];

    const { vectors } = await provider.embed(texts, "document");

    assert.deepEqual(
      calls.map((call) => call.request.input),
      [["aaaa", "bbbb"], ["cccc"], ["a text over the budget"], ["dddd"]],
    );
    assert.deepEqual(vectors, texts.map(vectorFor));
  });

  it("returns undefined tokens when any request has no usage", async () => {
    let call = 0;
    const { client } = fakeClient((texts) =>
      answer(texts, call++ === 0 ? 10 : null),
    );
    const provider = new VoyageEmbeddingsProvider(client, {
      maxTokensPerRequest: 1,
    });

    const { inputTokens } = await provider.embed(["aaaa", "bbbb"], "document");

    assert.equal(inputTokens, undefined);
  });

  it("rethrows a client error as the same instance", async () => {
    const failure = new Error("429 Too Many Requests");
    const { client } = fakeClient(() => {
      throw failure;
    });
    const provider = new VoyageEmbeddingsProvider(client);

    await assert.rejects(
      provider.embed(["a"], "document"),
      (err: unknown) => err === failure,
    );
  });
});
