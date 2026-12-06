import type pg from "pg";
import type { PipelineVersion } from "../ingest/pipeline-version.js";

/** The stored version has the same id but another embeddings model or dimensions. */
export class PipelineVersionMismatchError extends Error {
  override name = "PipelineVersionMismatchError";
}

/**
 * Registers the version this code produces, at worker startup. A new id is inserted;
 * an existing one must have the same model and dimensions, or the vectors would mix
 * two spaces under one id. A different description only logs a warning: the stored
 * one is kept, so rewording it does not stop the worker.
 */
export async function registerPipelineVersion(
  db: pg.Pool,
  version: PipelineVersion,
): Promise<void> {
  await db.query(
    `INSERT INTO pipeline_versions (id, embedding_model, embedding_dimensions, description)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [
      version.id,
      version.embeddingModel,
      version.embeddingDimensions,
      version.description,
    ],
  );

  const { rows } = await db.query<{
    embedding_model: string;
    embedding_dimensions: number;
    description: string;
  }>(
    "SELECT embedding_model, embedding_dimensions, description FROM pipeline_versions WHERE id = $1",
    [version.id],
  );
  const stored = rows[0];
  if (!stored) {
    throw new Error(`Pipeline version ${version.id} was not stored.`);
  }

  if (
    stored.embedding_model !== version.embeddingModel ||
    stored.embedding_dimensions !== version.embeddingDimensions
  ) {
    throw new PipelineVersionMismatchError(
      `Pipeline version ${version.id} is stored with ${stored.embedding_model}@${stored.embedding_dimensions}, ` +
        `but this worker uses ${version.embeddingModel}@${version.embeddingDimensions}.`,
    );
  }

  if (stored.description !== version.description) {
    console.warn(
      `Pipeline version ${version.id}: the stored description differs from the code's; keeping the stored one.`,
    );
  }
}
