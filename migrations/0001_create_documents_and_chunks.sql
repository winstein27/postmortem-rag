-- Also created by docker/postgres/init.sql locally, but init.sql does not run on a managed database (RDS).
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per pipeline version. The worker registers its current version at startup;
-- the query API reads the embeddings model from here to embed questions compatibly.
CREATE TABLE pipeline_versions (
  id                   text        PRIMARY KEY, -- e.g. 'chunk-v1+voyage-4-large@1024'
  embedding_model      text        NOT NULL,
  embedding_dimensions integer     NOT NULL,
  description          text        NOT NULL,    -- the chunking rules, in words
  created_at           timestamptz NOT NULL DEFAULT now()
);

-- One row per postmortem URL, with everything extracted from the page,
-- so chunking and embeddings can be redone without downloading it again.
CREATE TABLE documents (
  id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  url              text        NOT NULL UNIQUE,
  title            text        NOT NULL,
  incident_date    date,                        -- null when the title has no date
  published_date   date        NOT NULL,
  sections         jsonb       NOT NULL,        -- [{ "title": ..., "content": ... }], the input to chunking
  content          text        NOT NULL,
  content_hash     text        NOT NULL,        -- sha256 hex of the extracted data
  pipeline_version text        NOT NULL REFERENCES pipeline_versions (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE chunks (
  id            bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id   bigint       NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  ordinal       integer      NOT NULL,          -- position within the document, starting at 0
  section_title text,                           -- null for text before the first heading
  content       text         NOT NULL,
  embedding     vector(1024) NOT NULL,
  UNIQUE (document_id, ordinal)                 -- also serves as the index on document_id
);

-- No vector index yet: with a few thousand chunks an exact scan is fast and has full recall.
-- An HNSW index comes in its own migration when the corpus grows.
