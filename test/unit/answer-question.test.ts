import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { answerQuestion } from "../../src/answer/answer-question.js";
import { UncitedAnswerError } from "../../src/answer/parse-answer.js";
import {
  buildUserMessage,
  NO_ANSWER,
  SYSTEM_PROMPT,
} from "../../src/answer/prompt.js";
import { currentPipelineVersion } from "../../src/ingest/pipeline-version.js";
import { LlmRefusalError } from "../../src/llm/llm-provider.js";
import { FakeChunkSearch } from "../fakes/fake-chunk-search.js";
import { FakeEmbeddingsProvider } from "../fakes/fake-embeddings-provider.js";
import { FakeLlmProvider } from "../fakes/fake-llm-provider.js";
import { retrievedChunk } from "../fakes/retrieved-chunk.js";

const QUESTION = "What caused the widget outage?";
const chunks = [1, 2, 3].map((n) =>
  retrievedChunk({ chunkId: String(n * 10), content: `Excerpt ${n}.` }),
);

function setup() {
  const search = new FakeChunkSearch();
  search.result = chunks;
  const provider = new FakeEmbeddingsProvider();
  return {
    search,
    provider,
    pipelineVersion: currentPipelineVersion(provider),
    llm: new FakeLlmProvider(),
  };
}

describe("answerQuestion", () => {
  it("sends the system prompt, the excerpts, and the question to the LLM", async () => {
    const deps = setup();

    await answerQuestion(QUESTION, deps);

    assert.deepEqual(deps.llm.requests, [
      {
        system: SYSTEM_PROMPT,
        user: buildUserMessage(QUESTION, chunks),
        maxOutputTokens: 4096,
      },
    ]);
  });

  it("returns only the cited sources, with their original numbers", async () => {
    const deps = setup();
    deps.llm.text = "B [3]. A [1].";

    assert.deepEqual(await answerQuestion(QUESTION, deps), {
      answered: true,
      text: "B [3]. A [1].",
      sources: [
        { n: 1, chunk: chunks[0] },
        { n: 3, chunk: chunks[2] },
      ],
      invalidCitations: [],
    });
  });

  it("removes and logs a citation of an excerpt that was not sent", async (t) => {
    const deps = setup();
    const warn = t.mock.method(console, "warn", () => {});
    deps.llm.text = "A [1]. B [4].";

    const answer = await answerQuestion(QUESTION, deps);

    assert.deepEqual(answer, {
      answered: true,
      text: "A [1]. B.",
      sources: [{ n: 1, chunk: chunks[0] }],
      invalidCitations: [4],
    });
    assert.equal(warn.mock.callCount(), 1);
  });

  it("logs nothing when every citation is valid", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});

    await answerQuestion(QUESTION, setup());

    assert.equal(warn.mock.callCount(), 0);
  });

  it("reports that the excerpts do not answer the question", async () => {
    const deps = setup();
    deps.llm.text = NO_ANSWER;

    assert.deepEqual(await answerQuestion(QUESTION, deps), { answered: false });
  });

  it("does not call the LLM when the search finds nothing", async () => {
    const deps = setup();
    deps.search.result = [];

    assert.deepEqual(await answerQuestion(QUESTION, deps), { answered: false });
    assert.equal(deps.llm.requests.length, 0);
  });

  it("rejects an answer without citations", async () => {
    const deps = setup();
    deps.llm.text = "A widget failed.";

    await assert.rejects(answerQuestion(QUESTION, deps), UncitedAnswerError);
  });

  it("rethrows a search error without calling the LLM", async () => {
    const deps = setup();
    deps.search.error = new Error("connection refused");

    await assert.rejects(answerQuestion(QUESTION, deps), deps.search.error);
    assert.equal(deps.llm.requests.length, 0);
  });

  it("rethrows an LLM error unchanged", async () => {
    const deps = setup();
    deps.llm.error = new LlmRefusalError("declined");

    await assert.rejects(answerQuestion(QUESTION, deps), deps.llm.error);
  });
});
