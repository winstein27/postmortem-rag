-- Chunking chunk-v1 (docs/pipeline-versions.md).
-- No defaults: chunks is still empty when this is applied, since the worker does not store anything yet.
ALTER TABLE chunks
  -- 'Title: ...\nIncident date: ...\nSection: ...'. The embedded text is
  -- embedding_prefix || E'\n\n' || content; it is never stored as a whole.
  ADD COLUMN embedding_prefix text    NOT NULL,
  -- Tokens of content only, not of the prefix (Voyage tokenizer of the embeddings model).
  ADD COLUMN token_count      integer NOT NULL CHECK (token_count > 0);
