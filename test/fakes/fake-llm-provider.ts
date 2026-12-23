import type {
  LlmProvider,
  LlmRequest,
  LlmResponse,
} from "../../src/llm/llm-provider.js";

/** An LLM with no network: records each request, then returns `text` or throws `error`. */
export class FakeLlmProvider implements LlmProvider {
  readonly model = "fake-llm";
  readonly requests: LlmRequest[] = [];
  text = "A widget failed [1].";
  error: Error | undefined;

  async generate(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(request);
    if (this.error) throw this.error;
    return {
      text: this.text,
      model: this.model,
      inputTokens: 10,
      outputTokens: 5,
    };
  }
}
