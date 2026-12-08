import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import {
  CLAUDE_LLM,
  ClaudeLlmProvider,
  type ClaudeClient,
  type ClaudeMessage,
  type ClaudeRequestOptions,
} from "../../src/llm/claude-provider.js";
import {
  InvalidLlmResponseError,
  LlmRefusalError,
  LlmTruncatedError,
  type LlmRequest,
} from "../../src/llm/llm-provider.js";

type Body = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Block = Anthropic.Beta.Messages.BetaContentBlock;
type StopDetails = Anthropic.Beta.Messages.BetaRefusalStopDetails;

const request: LlmRequest = {
  system: "Answer only from the excerpts.",
  user: "What happened?\n\n[1] An excerpt.",
  maxOutputTokens: 1024,
};

const text = (value: string): Block => ({
  type: "text",
  text: value,
  citations: null,
});

const thinking = (value = "Some reasoning."): Block => ({
  type: "thinking",
  thinking: value,
  signature: "sig",
});

/** A refusal's stop details, with only the category set. */
const refusal = (category: StopDetails["category"]): StopDetails => ({
  type: "refusal",
  category,
  explanation: null,
  fallback_credit_token: null,
  fallback_has_prefill_claim: null,
  recommended_model: null,
});

/** A finished answer from the requested model, overridable field by field. */
function message(overrides: Partial<ClaudeMessage> = {}): ClaudeMessage {
  return {
    content: [text("An answer [1].")],
    model: CLAUDE_LLM.model,
    stop_reason: "end_turn",
    stop_details: null,
    usage: { input_tokens: 120, output_tokens: 30 },
    ...overrides,
  };
}

/** Fake ClaudeClient: records every request and its options, answers with `respond`. */
function fakeClient(respond: () => ClaudeMessage | Promise<ClaudeMessage>) {
  const calls: { body: Body; options?: ClaudeRequestOptions }[] = [];
  const client: ClaudeClient = {
    beta: {
      messages: {
        async create(body, options) {
          calls.push(options ? { body, options } : { body });
          return respond();
        },
      },
    },
  };
  return { client, calls };
}

describe("ClaudeLlmProvider", () => {
  it("reports the Claude model", () => {
    const provider = new ClaudeLlmProvider(fakeClient(message).client);

    assert.equal(provider.model, "claude-sonnet-5-5");
  });

  it("accepts the real Anthropic client", () => {
    const client = new Anthropic({ apiKey: "unused" });

    assert.equal(new ClaudeLlmProvider(client).model, "claude-sonnet-5-5");
  });

  it("sends the model, prompt, token limit, effort, fallback, and time limits", async () => {
    const { client, calls } = fakeClient(message);
    const provider = new ClaudeLlmProvider(client);

    await provider.generate(request);

    assert.deepEqual(calls, [
      {
        body: {
          model: "claude-sonnet-5-5",
          system: request.system,
          messages: [{ role: "user", content: request.user }],
          max_tokens: 1024,
          output_config: { effort: "medium" },
          fallbacks: "default",
          betas: ["server-side-fallback-2026-07-01"],
        },
        options: { timeout: 30_000, maxRetries: 1 },
      },
    ]);
  });

  it("uses the time limits given to the constructor", async () => {
    const { client, calls } = fakeClient(message);
    const provider = new ClaudeLlmProvider(client, {
      timeoutMs: 5_000,
      maxRetries: 0,
    });

    await provider.generate(request);

    assert.deepEqual(calls[0]?.options, { timeout: 5_000, maxRetries: 0 });
  });

  it("returns the text, the model that answered, and the tokens", async () => {
    const { client } = fakeClient(() => message({ model: "claude-opus-4-8" }));
    const provider = new ClaudeLlmProvider(client);

    assert.deepEqual(await provider.generate(request), {
      text: "An answer [1].",
      model: "claude-opus-4-8",
      inputTokens: 120,
      outputTokens: 30,
    });
  });

  it("joins the text blocks and skips thinking blocks", async () => {
    const { client } = fakeClient(() =>
      message({ content: [thinking(), text("First. "), text("Second.")] }),
    );
    const provider = new ClaudeLlmProvider(client);

    const { text: answer } = await provider.generate(request);

    assert.equal(answer, "First. Second.");
  });

  it("throws LlmRefusalError with the category on a refusal", async () => {
    const { client } = fakeClient(() =>
      message({
        content: [],
        stop_reason: "refusal",
        stop_details: refusal("cyber"),
      }),
    );
    const provider = new ClaudeLlmProvider(client);

    await assert.rejects(provider.generate(request), (error: unknown) => {
      assert.ok(error instanceof LlmRefusalError);
      assert.match(error.message, /\(cyber\)/);
      return true;
    });
  });

  it("throws LlmRefusalError on a refusal that comes after partial text", async () => {
    const { client } = fakeClient(() =>
      message({
        content: [text("A partial ans")],
        stop_reason: "refusal",
        stop_details: refusal("cyber"),
      }),
    );
    const provider = new ClaudeLlmProvider(client);

    await assert.rejects(provider.generate(request), LlmRefusalError);
  });

  it("names a refusal without a category as uncategorized", async () => {
    const { client } = fakeClient(() =>
      message({
        content: [],
        stop_reason: "refusal",
        stop_details: refusal(null),
      }),
    );
    const provider = new ClaudeLlmProvider(client);

    await assert.rejects(provider.generate(request), (error: unknown) => {
      assert.ok(error instanceof LlmRefusalError);
      assert.match(error.message, /\(uncategorized\)/);
      return true;
    });
  });

  it("throws LlmTruncatedError when the answer hits the token limit", async () => {
    const { client } = fakeClient(() => message({ stop_reason: "max_tokens" }));
    const provider = new ClaudeLlmProvider(client);

    await assert.rejects(provider.generate(request), LlmTruncatedError);
  });

  it("throws LlmTruncatedError when the answer hits the context window", async () => {
    const { client } = fakeClient(() =>
      message({ stop_reason: "model_context_window_exceeded" }),
    );
    const provider = new ClaudeLlmProvider(client);

    await assert.rejects(provider.generate(request), LlmTruncatedError);
  });

  it("throws InvalidLlmResponseError when there is no text block", async () => {
    const { client } = fakeClient(() => message({ content: [thinking("")] }));
    const provider = new ClaudeLlmProvider(client);

    await assert.rejects(provider.generate(request), InvalidLlmResponseError);
  });

  it("rethrows client errors unchanged", async () => {
    const failure = new Error("connection reset");
    const { client } = fakeClient(() => {
      throw failure;
    });
    const provider = new ClaudeLlmProvider(client);

    await assert.rejects(provider.generate(request), (error) => {
      assert.equal(error, failure);
      return true;
    });
  });
});
