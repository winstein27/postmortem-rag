import type {
  EmbedRequest,
  EmbedResponse,
  GeneratedVoyageAIClient,
} from "voyageai";
import { estimateTokens } from "../ingest/estimate-tokens.js";
import {
  InvalidEmbeddingsError,
  type EmbeddingPurpose,
  type Embeddings,
  type EmbeddingsProvider,
} from "./embeddings-provider.js";

/** Part of the pipeline version: changing either means a new version. */
export const VOYAGE_EMBEDDINGS = {
  model: "voyage-4-large",
  dimensions: 1024,
} as const;

export type VoyageRequestOptions = GeneratedVoyageAIClient.RequestOptions;

/** The part of VoyageAIClient the adapter uses, so tests pass a fake client. */
export interface VoyageClient {
  embed(
    request: EmbedRequest,
    options?: VoyageRequestOptions,
  ): Promise<EmbedResponse>;
}

/** Voyage accepts at most 1,000 texts per request. */
const MAX_TEXTS_PER_REQUEST = 1000;

/**
 * Voyage accepts at most 120K tokens per request for voyage-4-large. The budget
 * counts estimated tokens, which run low on dense text, so it keeps a 20% margin.
 */
const MAX_TOKENS_PER_REQUEST = 100_000;

/**
 * One call takes at most 30 s by default, with no retries in the SDK: its default of
 * 2 retries could outlast the 60 s visibility timeout. The queue retries the message
 * instead.
 */
const TIMEOUT_SECONDS = 30;
const MAX_RETRIES = 0;

export class VoyageEmbeddingsProvider implements EmbeddingsProvider {
  readonly model = VOYAGE_EMBEDDINGS.model;
  readonly dimensions = VOYAGE_EMBEDDINGS.dimensions;
  readonly #client: VoyageClient;
  readonly #maxTokensPerRequest: number;
  readonly #options: VoyageRequestOptions;

  constructor(
    client: VoyageClient,
    {
      maxTokensPerRequest = MAX_TOKENS_PER_REQUEST,
      timeoutSeconds = TIMEOUT_SECONDS,
    } = {},
  ) {
    this.#client = client;
    this.#maxTokensPerRequest = maxTokensPerRequest;
    this.#options = {
      timeoutInSeconds: timeoutSeconds,
      maxRetries: MAX_RETRIES,
    };
  }

  /**
   * Usually one request per call. Texts over the API limits go in sequential
   * requests, in order. Tokens are the sum over all requests, or undefined when
   * any response does not report them.
   */
  async embed(
    texts: readonly string[],
    purpose: EmbeddingPurpose,
  ): Promise<Embeddings> {
    const vectors: number[][] = [];
    let inputTokens: number | undefined = 0;

    for (const batch of this.#batches(texts)) {
      const response = await this.#client.embed(
        {
          input: batch,
          model: this.model,
          inputType: purpose,
          outputDimension: this.dimensions,
          truncation: false,
        },
        this.#options,
      );

      vectors.push(...inOrder(response, batch.length));
      const tokens = response.usage?.totalTokens;
      inputTokens =
        inputTokens === undefined || tokens === undefined
          ? undefined
          : inputTokens + tokens;
    }

    return { vectors, inputTokens };
  }

  /**
   * Groups texts in order, each group within the text limit and the token budget.
   * A text over the budget alone goes in a group of its own; the API rejects it
   * only if it is over the context length.
   */
  *#batches(texts: readonly string[]): Generator<string[]> {
    let batch: string[] = [];
    let tokens = 0;

    for (const text of texts) {
      const textTokens = estimateTokens(text);
      const full =
        batch.length === MAX_TEXTS_PER_REQUEST ||
        tokens + textTokens > this.#maxTokensPerRequest;

      if (batch.length > 0 && full) {
        yield batch;
        batch = [];
        tokens = 0;
      }
      batch.push(text);
      tokens += textTokens;
    }

    if (batch.length > 0) {
      yield batch;
    }
  }
}

/**
 * Puts each embedding at the position of its `index`. Every field of the SDK
 * response is optional in its types, so a missing one is an invalid answer, as is
 * a repeated or out-of-range index or a text left without a vector.
 */
function inOrder(response: EmbedResponse, count: number): number[][] {
  if (!response.data) {
    throw new InvalidEmbeddingsError("Voyage response has no data");
  }

  const vectors = Array.from<number[] | undefined>({ length: count });
  for (const item of response.data) {
    const { embedding, index } = item;
    if (embedding === undefined || index === undefined) {
      throw new InvalidEmbeddingsError(
        "Voyage response has an item without an embedding or an index",
      );
    }
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new InvalidEmbeddingsError(
        `Voyage response has index ${index} for ${count} texts`,
      );
    }
    if (vectors[index] !== undefined) {
      throw new InvalidEmbeddingsError(
        `Voyage response repeats index ${index}`,
      );
    }
    vectors[index] = embedding;
  }

  const missing = vectors.findIndex((vector) => vector === undefined);
  if (missing !== -1) {
    throw new InvalidEmbeddingsError(
      `Voyage response has no vector for text ${missing} of ${count}`,
    );
  }
  return vectors as number[][];
}
