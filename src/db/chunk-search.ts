import type pg from "pg";
import pgvector from "pgvector/pg";

/** A stored chunk found by a search, with what an answer needs to cite it. */
export interface RetrievedChunk {
  /** `chunks.id`: a bigint, which pg returns as a string. */
  chunkId: string;
  url: string;
  title: string;
  /** 'YYYY-MM-DD', or null when the title has no date. */
  incidentDate: string | null;
  /** 'YYYY-MM-DD'. */
  publishedDate: string;
  /** Position within the document, starting at 0. */
  ordinal: number;
  sectionTitle: string | null;
  content: string;
  /** Cosine distance to the question: 0 is the same direction, 2 the opposite. */
  distance: number;
}

export interface ChunkSearch {
  /**
   * The chunks nearest to `embedding`, nearest first: at most `limit`, only from
   * documents of `pipelineVersion`. There is no maximum distance, so the nearest
   * chunks may still be unrelated to the question.
   */
  nearest(
    embedding: number[],
    pipelineVersion: string,
    limit: number,
  ): Promise<RetrievedChunk[]>;
}

export class PostgresChunkSearch implements ChunkSearch {
  readonly #pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.#pool = pool;
  }

  async nearest(
    embedding: number[],
    pipelineVersion: string,
    limit: number,
  ): Promise<RetrievedChunk[]> {
    // Exact scan: there is no vector index, so no near chunk is missed. The version
    // filter keeps out vectors of another model, whose distances mean nothing here.
    // The id breaks ties, so the same question always gets the same order.
    const { rows } = await this.#pool.query<RetrievedChunk>(
      `SELECT c.id AS "chunkId",
              d.url,
              d.title,
              d.incident_date AS "incidentDate",
              d.published_date AS "publishedDate",
              c.ordinal,
              c.section_title AS "sectionTitle",
              c.content,
              c.embedding <=> $1 AS distance
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       WHERE d.pipeline_version = $2
       ORDER BY distance, c.id
       LIMIT $3`,
      [pgvector.toSql(embedding), pipelineVersion, limit],
    );
    return rows;
  }
}
