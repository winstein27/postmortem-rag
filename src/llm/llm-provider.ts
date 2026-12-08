export interface LlmRequest {
  /** Fixed instructions (the system prompt). */
  system: string;
  /** The user message: the question and the numbered excerpts, built by the caller. */
  user: string;
  /** Ceiling on the tokens of the answer. */
  maxOutputTokens: number;
}

export interface LlmResponse {
  /** The answer's text blocks joined in order; thinking blocks are left out. */
  text: string;
  /** The model that answered, which differs from the requested one after a fallback. */
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * A language model behind a common contract, so it can be swapped (including for a
 * local model). Provider errors (network, timeout, rejected request) are rethrown
 * unchanged; the errors below cover answers that arrived but cannot be used.
 */
export interface LlmProvider {
  /** Requested model id (e.g. "claude-sonnet-5-5"). */
  readonly model: string;
  generate(request: LlmRequest): Promise<LlmResponse>;
}

/** The model declined to answer, after any fallback the provider runs. */
export class LlmRefusalError extends Error {
  override name = "LlmRefusalError";
}

/** The answer was cut off at `maxOutputTokens`. */
export class LlmTruncatedError extends Error {
  override name = "LlmTruncatedError";
}

/** The provider answered, but the answer has no usable text. */
export class InvalidLlmResponseError extends Error {
  override name = "InvalidLlmResponseError";
}
