/** What the text is for: stored chunks or a user's question. Each adapter maps it to its API. */
export type EmbeddingPurpose = "document" | "query";

/**
 * An embeddings service behind a common contract, so it can be swapped. Vectors from
 * different models are not comparable: a new model means a new pipeline version.
 */
export interface EmbeddingsProvider {
  /** Model id, recorded in pipeline_versions (e.g. "voyage-4-large"). */
  readonly model: string;
  /** Length of every vector this provider returns (e.g. 1024). */
  readonly dimensions: number;
  /** One vector per text, in the same order as `texts`. */
  embed(
    texts: readonly string[],
    purpose: EmbeddingPurpose,
  ): Promise<number[][]>;
}

/** The provider answered, but the answer cannot be used. */
export class InvalidEmbeddingsError extends Error {
  override name = "InvalidEmbeddingsError";
}

/**
 * Calls the provider and checks the answer: one vector per text, each with
 * `provider.dimensions` finite numbers. An empty list returns [] without a call.
 * Provider errors (network, timeout, rejected request) are rethrown unchanged.
 */
export async function embedTexts(
  provider: EmbeddingsProvider,
  texts: readonly string[],
  purpose: EmbeddingPurpose,
): Promise<number[][]> {
  if (texts.length === 0) {
    return [];
  }

  const vectors = await provider.embed(texts, purpose);

  if (vectors.length !== texts.length) {
    throw new InvalidEmbeddingsError(
      `${provider.model} returned ${vectors.length} vectors for ${texts.length} texts`,
    );
  }

  vectors.forEach((vector, i) => {
    if (vector.length !== provider.dimensions) {
      throw new InvalidEmbeddingsError(
        `${provider.model}: vector ${i} has ${vector.length} dimensions, expected ${provider.dimensions}`,
      );
    }
    const bad = vector.findIndex((value) => !Number.isFinite(value));
    if (bad !== -1) {
      throw new InvalidEmbeddingsError(
        `${provider.model}: vector ${i} has a non-finite value at ${bad}`,
      );
    }
  });

  return vectors;
}
