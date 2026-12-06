import type pg from "pg";
import pgvector from "pgvector/pg";
import type { ExtractedPage } from "../ingest/extracted-page.js";

/** A `documents` row as the worker writes it. Dates are 'YYYY-MM-DD' strings. */
export interface StoredDocument {
  url: string;
  title: string;
  incidentDate: string | null;
  publishDate: string;
  sections: ExtractedPage["sections"];
  content: string;
  contentHash: string;
  pipelineVersion: string;
  estimatedInputTokens: number;
  embeddingInputTokens: number | null;
}

/** A `chunks` row as the worker writes it. */
export interface StoredChunk {
  ordinal: number;
  sectionTitle: string | null;
  embeddingPrefix: string;
  content: string;
  tokenCount: number;
  embedding: number[];
}

/** What decides whether a stored document is current. */
export interface DocumentState {
  contentHash: string;
  pipelineVersion: string;
}

export interface DocumentStore {
  /** Hash and version of the stored document, or undefined when the URL is new. */
  findState(url: string): Promise<DocumentState | undefined>;
  /**
   * In one transaction: upserts the document and replaces its chunks. "unchanged"
   * when the stored hash and version already match: nothing is written.
   */
  replace(
    document: StoredDocument,
    chunks: StoredChunk[],
  ): Promise<"replaced" | "unchanged">;
}

export class PostgresDocumentStore implements DocumentStore {
  readonly #pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.#pool = pool;
  }

  async findState(url: string): Promise<DocumentState | undefined> {
    const { rows } = await this.#pool.query<{
      content_hash: string;
      pipeline_version: string;
    }>("SELECT content_hash, pipeline_version FROM documents WHERE url = $1", [
      url,
    ]);
    const row = rows[0];
    return row
      ? { contentHash: row.content_hash, pipelineVersion: row.pipeline_version }
      : undefined;
  }

  async replace(
    document: StoredDocument,
    chunks: StoredChunk[],
  ): Promise<"replaced" | "unchanged"> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");

      // The WHERE makes the upsert itself idempotent: when the stored hash and version
      // already match, no row is updated or returned, and the chunks are left alone.
      // The row lock also orders two deliveries of the same URL: the second waits for
      // the first to commit, then sees a current document.
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO documents (url, title, incident_date, published_date, sections, content,
                                content_hash, pipeline_version, estimated_input_tokens, embedding_input_tokens)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (url) DO UPDATE SET
           title = EXCLUDED.title,
           incident_date = EXCLUDED.incident_date,
           published_date = EXCLUDED.published_date,
           sections = EXCLUDED.sections,
           content = EXCLUDED.content,
           content_hash = EXCLUDED.content_hash,
           pipeline_version = EXCLUDED.pipeline_version,
           estimated_input_tokens = EXCLUDED.estimated_input_tokens,
           embedding_input_tokens = EXCLUDED.embedding_input_tokens,
           updated_at = now()
         WHERE documents.content_hash <> EXCLUDED.content_hash
            OR documents.pipeline_version <> EXCLUDED.pipeline_version
         RETURNING id`,
        [
          document.url,
          document.title,
          document.incidentDate,
          document.publishDate,
          JSON.stringify(document.sections),
          document.content,
          document.contentHash,
          document.pipelineVersion,
          document.estimatedInputTokens,
          document.embeddingInputTokens,
        ],
      );

      const documentId = rows[0]?.id;
      if (documentId === undefined) {
        await client.query("COMMIT");
        return "unchanged";
      }

      await client.query("DELETE FROM chunks WHERE document_id = $1", [
        documentId,
      ]);
      for (const chunk of chunks) {
        await client.query(
          `INSERT INTO chunks (document_id, ordinal, section_title, embedding_prefix, content, token_count, embedding)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            documentId,
            chunk.ordinal,
            chunk.sectionTitle,
            chunk.embeddingPrefix,
            chunk.content,
            chunk.tokenCount,
            pgvector.toSql(chunk.embedding),
          ],
        );
      }

      await client.query("COMMIT");
      return "replaced";
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}
