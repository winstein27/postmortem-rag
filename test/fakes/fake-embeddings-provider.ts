import { createHash } from "node:crypto";
import type {
  EmbeddingPurpose,
  Embeddings,
  EmbeddingsProvider,
} from "../../src/embeddings/embeddings-provider.js";

/**
 * A deterministic embeddings provider with no network. Each vector comes from the
 * SHA-256 of the text, so the same text always gives the same vector and different
 * texts give different vectors. Records every call. `respond` replaces the vectors,
 * so a test can return wrong ones or throw. `inputTokens` is reported as set.
 */
export class FakeEmbeddingsProvider implements EmbeddingsProvider {
  readonly model: string;
  readonly dimensions: number;
  readonly calls: { texts: string[]; purpose: EmbeddingPurpose }[] = [];
  respond: ((texts: readonly string[]) => Promise<number[][]>) | undefined;
  inputTokens: number | undefined;

  constructor({ model = "fake-model", dimensions = 4 } = {}) {
    this.model = model;
    this.dimensions = dimensions;
  }

  async embed(
    texts: readonly string[],
    purpose: EmbeddingPurpose,
  ): Promise<Embeddings> {
    this.calls.push({ texts: [...texts], purpose });
    const vectors = this.respond
      ? await this.respond(texts)
      : texts.map((text) => fakeVector(text, this.dimensions));
    return { vectors, inputTokens: this.inputTokens };
  }
}

/** `dimensions` numbers in [-1, 1), from SHA-256 of the text and a block counter. */
export function fakeVector(text: string, dimensions: number): number[] {
  const values: number[] = [];
  for (let block = 0; values.length < dimensions; block++) {
    const digest = createHash("sha256").update(`${block}:${text}`).digest();
    for (const byte of digest) {
      if (values.length === dimensions) break;
      values.push(byte / 128 - 1);
    }
  }
  return values;
}
