import type { EmbeddingsProvider } from "../embeddings/embeddings-provider.js";
import { CHUNKING } from "./chunk-page.js";

/** A row of `pipeline_versions`: what shapes the stored chunks and their vectors. */
export interface PipelineVersion {
  id: string;
  embeddingModel: string;
  embeddingDimensions: number;
  description: string;
}

/**
 * The version this code produces: the chunking rules plus the embeddings model and
 * dimensions, e.g. "chunk-v1+voyage-4-large@1024".
 */
export function currentPipelineVersion(
  provider: Pick<EmbeddingsProvider, "model" | "dimensions">,
): PipelineVersion {
  return {
    id: `${CHUNKING.version}+${provider.model}@${provider.dimensions}`,
    embeddingModel: provider.model,
    embeddingDimensions: provider.dimensions,
    description: CHUNKING.description,
  };
}
