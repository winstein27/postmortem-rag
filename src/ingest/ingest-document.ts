import type { DocumentStore } from "../db/document-store.js";
import {
  embedTexts,
  type EmbeddingsProvider,
} from "../embeddings/embeddings-provider.js";
import { CHUNKING, chunkPage, embeddingInput } from "./chunk-page.js";
import { contentHash, toDay } from "./content-hash.js";
import { estimateTokens } from "./estimate-tokens.js";
import type { ExtractedPage } from "./extracted-page.js";
import type { PipelineVersion } from "./pipeline-version.js";

export interface IngestDeps {
  store: DocumentStore;
  provider: EmbeddingsProvider;
  pipelineVersion: PipelineVersion;
}

export type IngestOutcome =
  | { status: "unchanged" }
  | {
      status: "stored";
      chunks: number;
      estimatedInputTokens: number;
      embeddingInputTokens: number | undefined;
    };

/**
 * Stores an extracted page with its chunks and embeddings, idempotently. A document
 * whose hash and pipeline version match the stored ones is skipped before calling the
 * embeddings API. Otherwise the embeddings are created first, outside any transaction,
 * and the store replaces the document's chunks in one transaction.
 */
export async function ingestDocument(
  url: string,
  page: ExtractedPage,
  { store, provider, pipelineVersion }: IngestDeps,
): Promise<IngestOutcome> {
  const hash = contentHash(page);

  const state = await store.findState(url);
  if (
    state?.contentHash === hash &&
    state.pipelineVersion === pipelineVersion.id
  ) {
    return { status: "unchanged" };
  }

  const chunks = chunkPage(page, {
    countTokens: estimateTokens,
    maxTokens: CHUNKING.maxTokens,
    minTokens: CHUNKING.minTokens,
    maxOverlapTokens: CHUNKING.maxOverlapTokens,
  });
  if (chunks.length === 0) {
    // Extraction already rejects a page without sections, so this means every
    // section was blank: likely an extraction bug, worth seeing in the DLQ.
    throw new Error(`Page ${url} has no chunks: every section is blank.`);
  }

  const texts = chunks.map(embeddingInput);
  const { vectors, inputTokens } = await embedTexts(
    provider,
    texts,
    "document",
  );
  const estimatedInputTokens = texts.reduce(
    (sum, text) => sum + estimateTokens(text),
    0,
  );

  const result = await store.replace(
    {
      url,
      title: page.title,
      incidentDate: page.incidentDate ? toDay(page.incidentDate) : null,
      publishDate: toDay(page.publishDate),
      sections: page.sections,
      content: page.content,
      contentHash: hash,
      pipelineVersion: pipelineVersion.id,
      estimatedInputTokens,
      embeddingInputTokens: inputTokens ?? null,
    },
    chunks.map((chunk, i) => ({
      ordinal: chunk.ordinal,
      sectionTitle: chunk.sectionTitle,
      embeddingPrefix: chunk.embeddingPrefix,
      content: chunk.content,
      tokenCount: chunk.tokenCount,
      // embedTexts checked there is one vector per text.
      embedding: vectors[i]!,
    })),
  );

  if (result === "unchanged") {
    return { status: "unchanged" };
  }
  return {
    status: "stored",
    chunks: chunks.length,
    estimatedInputTokens,
    embeddingInputTokens: inputTokens,
  };
}
