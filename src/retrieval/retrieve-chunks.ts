import type { ChunkSearch, RetrievedChunk } from "../db/chunk-search.js";
import {
  embedTexts,
  type EmbeddingsProvider,
} from "../embeddings/embeddings-provider.js";
import type { PipelineVersion } from "../ingest/pipeline-version.js";

/** Chunks given to the LLM for each question. */
export const TOP_K = 5;

export interface RetrievalDeps {
  search: ChunkSearch;
  provider: EmbeddingsProvider;
  /** Built from `provider`, so the question and the chunks share one vector space. */
  pipelineVersion: PipelineVersion;
}

/**
 * The `TOP_K` chunks nearest to the question, nearest first. Embeddings and database
 * errors are rethrown unchanged.
 */
export async function retrieveChunks(
  question: string,
  { search, provider, pipelineVersion }: RetrievalDeps,
): Promise<RetrievedChunk[]> {
  const { vectors } = await embedTexts(provider, [question], "query");
  // embedTexts checked there is one vector per text.
  return search.nearest(vectors[0]!, pipelineVersion.id, TOP_K);
}
