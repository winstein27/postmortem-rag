import type Anthropic from "@anthropic-ai/sdk";
import {
  InvalidLlmResponseError,
  LlmRefusalError,
  LlmTruncatedError,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
} from "./llm-provider.js";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type CreateBody = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

export const CLAUDE_LLM = {
  model: "claude-sonnet-5-5",
  /** The model's default is "high"; a short answer from 5 excerpts needs less. */
  effort: "medium",
} as const;

/**
 * On a refusal, the API reruns the request on the model Anthropic recommends for
 * the refusal category, in the same call. Answers then report that model.
 */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Worst case about 60 s: one 30 s attempt and one retry (e.g. after a 529). */
const TIMEOUT_MS = 30_000;
const MAX_RETRIES = 1;

/** The fields of a response the adapter reads, so tests build small fakes. */
export type ClaudeMessage = Pick<
  BetaMessage,
  "content" | "model" | "stop_reason" | "stop_details"
> & { usage: Pick<BetaMessage["usage"], "input_tokens" | "output_tokens"> };

export interface ClaudeRequestOptions {
  timeout: number;
  maxRetries: number;
}

/** The part of the Anthropic client the adapter uses, so tests pass a fake client. */
export interface ClaudeClient {
  beta: {
    messages: {
      create(
        body: CreateBody,
        options?: ClaudeRequestOptions,
      ): Promise<ClaudeMessage>;
    };
  };
}

export class ClaudeLlmProvider implements LlmProvider {
  readonly model = CLAUDE_LLM.model;
  readonly #client: ClaudeClient;
  readonly #options: ClaudeRequestOptions;

  constructor(
    client: ClaudeClient,
    { timeoutMs = TIMEOUT_MS, maxRetries = MAX_RETRIES } = {},
  ) {
    this.#client = client;
    this.#options = { timeout: timeoutMs, maxRetries };
  }

  /** One non-streaming request. */
  async generate(request: LlmRequest): Promise<LlmResponse> {
    const response = await this.#client.beta.messages.create(
      {
        model: this.model,
        system: request.system,
        messages: [{ role: "user", content: request.user }],
        max_tokens: request.maxOutputTokens,
        output_config: { effort: CLAUDE_LLM.effort },
        fallbacks: "default",
        betas: [FALLBACK_BETA],
      },
      this.#options,
    );

    if (response.stop_reason === "refusal") {
      const category = response.stop_details?.category ?? "uncategorized";
      throw new LlmRefusalError(
        `${response.model} declined to answer (${category})`,
      );
    }
    if (response.stop_reason === "max_tokens") {
      throw new LlmTruncatedError(
        `${response.model} reached the limit of ${request.maxOutputTokens} output tokens`,
      );
    }
    if (response.stop_reason === "model_context_window_exceeded") {
      throw new LlmTruncatedError(
        `${response.model} reached the end of its context window`,
      );
    }

    const texts = response.content.flatMap((block) =>
      block.type === "text" ? [block.text] : [],
    );
    if (texts.length === 0) {
      throw new InvalidLlmResponseError(
        `${response.model} returned no text (stop reason: ${response.stop_reason})`,
      );
    }

    return {
      text: texts.join(""),
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    };
  }
}
