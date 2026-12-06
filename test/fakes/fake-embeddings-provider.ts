import { createHash } from "node:crypto";
import type {
  EmbeddingPurpose,
  EmbeddingsProvider,
} from "../../src/embeddings/embeddings-provider.js";

/**
 * A deterministic embeddings provider with no network. Each vector comes from the
 * SHA-256 of the text, so the same text always gives the same vector and different
 * texts give different vectors. Records every call. `respond` replaces the answer,
 * so a test can return a wrong one or throw.
 */
export class FakeEmbeddingsProvider implements EmbeddingsProvider {
  readonly model: string;
  readonly dimensions: number;
  readonly calls: { texts: string[]; purpose: EmbeddingPurpose }[] = [];
  respond: ((texts: readonly string[]) => Promise<number[][]>) | undefined;

  constructor({ model = "fake-model", dimensions = 4 } = {}) {
    this.model = model;
    this.dimensions = dimensions;
  }

  async embed(
    texts: readonly string[],
    purpose: EmbeddingPurpose,
  ): Promise<number[][]> {
    this.calls.push({ texts: [...texts], purpose });
    if (this.respond) {
      return this.respond(texts);
    }
    return texts.map((text) => fakeVector(text, this.dimensions));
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
