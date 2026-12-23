import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NO_ANSWER } from "../../src/answer/prompt.js";
import { buildServer } from "../../src/api/build-server.js";
import { currentPipelineVersion } from "../../src/ingest/pipeline-version.js";
import {
  InvalidLlmResponseError,
  LlmRefusalError,
  LlmTruncatedError,
} from "../../src/llm/llm-provider.js";
import { FakeChunkSearch } from "../fakes/fake-chunk-search.js";
import { FakeEmbeddingsProvider } from "../fakes/fake-embeddings-provider.js";
import { FakeLlmProvider } from "../fakes/fake-llm-provider.js";
import { retrievedChunk } from "../fakes/retrieved-chunk.js";

const QUESTION = "What caused the widget outage?";

/** The real route and answer step over fake search, embeddings, and LLM. */
function setup() {
  const search = new FakeChunkSearch();
  search.result = [
    retrievedChunk(),
    retrievedChunk({
      url: "https://blog.example.com/gadget-outage",
      title: "Gadget outage",
      sectionTitle: null,
      content: "Gadgets were slow.",
    }),
  ];
  const provider = new FakeEmbeddingsProvider();
  const llm = new FakeLlmProvider();
  const app = buildServer({
    search,
    provider,
    pipelineVersion: currentPipelineVersion(provider),
    llm,
  });
  const ask = (payload: object) =>
    app.inject({ method: "POST", url: "/ask", payload });
  return { app, ask, search, provider, llm };
}

describe("POST /ask", () => {
  it("returns the answer with its cited sources", async () => {
    const { ask, llm } = setup();
    llm.text = "Gadgets were slow [2].";

    const response = await ask({ question: QUESTION });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      answered: true,
      answer: "Gadgets were slow [2].",
      sources: [
        {
          n: 2,
          title: "Gadget outage",
          section: null,
          url: "https://blog.example.com/gadget-outage",
          excerpt: "Gadgets were slow.",
        },
      ],
    });
  });

  it("returns answered: false when the postmortems do not answer", async () => {
    const { ask, llm } = setup();
    llm.text = NO_ANSWER;

    const response = await ask({ question: QUESTION });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      answered: false,
      answer: null,
      sources: [],
    });
  });

  it("trims the question", async () => {
    const { ask, provider } = setup();

    await ask({ question: `  ${QUESTION}\n` });

    assert.deepEqual(provider.calls[0]?.texts, [QUESTION]);
  });

  it("accepts a question of 500 characters", async () => {
    const { ask } = setup();
    const response = await ask({ question: "a".repeat(500) });
    assert.equal(response.statusCode, 200);
  });

  for (const [name, payload] of [
    ["a missing question", {}],
    ["a question that is not text", { question: 1 }],
    ["a blank question", { question: "  " }],
    ["a question over 500 characters", { question: "a".repeat(501) }],
  ] as const) {
    it(`rejects ${name} without calling any provider`, async () => {
      const { ask, provider, llm } = setup();

      const response = await ask(payload);

      assert.equal(response.statusCode, 400);
      const body = response.json<{ error: string; message: string }>();
      assert.equal(body.error, "invalid_request");
      assert.match(body.message, /question/);
      assert.equal(provider.calls.length, 0);
      assert.equal(llm.requests.length, 0);
    });
  }

  it("rejects malformed JSON", async () => {
    const { app } = setup();

    const response = await app.inject({
      method: "POST",
      url: "/ask",
      headers: { "content-type": "application/json" },
      payload: "{",
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.json<{ error: string }>().error, "invalid_request");
  });

  for (const error of [
    new LlmRefusalError("secret detail"),
    new LlmTruncatedError("secret detail"),
    new InvalidLlmResponseError("secret detail"),
  ]) {
    it(`returns 502 on ${error.name}, without its message`, async () => {
      const { ask, llm } = setup();
      llm.error = error;

      const response = await ask({ question: QUESTION });

      assert.equal(response.statusCode, 502);
      assert.equal(response.json<{ error: string }>().error, "unusable_answer");
      assert.ok(!response.body.includes("secret detail"));
    });
  }

  it("returns 502 for an answer without citations, without the answer", async () => {
    const { ask, llm } = setup();
    llm.text = "Uncited claim.";

    const response = await ask({ question: QUESTION });

    assert.equal(response.statusCode, 502);
    assert.equal(response.json<{ error: string }>().error, "unusable_answer");
    assert.ok(!response.body.includes("Uncited claim"));
  });

  it("returns 500 on any other error, without its message", async () => {
    const { ask, search } = setup();
    search.error = new Error("secret detail");

    const response = await ask({ question: QUESTION });

    assert.equal(response.statusCode, 500);
    assert.equal(response.json<{ error: string }>().error, "internal_error");
    assert.ok(!response.body.includes("secret detail"));
  });

  it("does not trust the status code of a provider error", async () => {
    const { ask, llm } = setup();
    // Provider SDK errors may carry the provider's own status, e.g. a 401 for our key.
    llm.error = Object.assign(new Error("secret detail"), { statusCode: 401 });

    const response = await ask({ question: QUESTION });

    assert.equal(response.statusCode, 500);
    assert.ok(!response.body.includes("secret detail"));
  });
});
