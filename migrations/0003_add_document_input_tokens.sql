-- Tokens sent to the embeddings API for a document: every chunk's prefix and content,
-- so overlap and prefixes count more than once. Not the size of the document.
-- Comparing the two columns measures the error of the token estimate on the real corpus.
-- No defaults: documents is still empty when this is applied, since the worker does not store anything yet.
ALTER TABLE documents
  -- Sum of estimateTokens (characters / 4) over the embedded texts.
  ADD COLUMN estimated_input_tokens integer NOT NULL CHECK (estimated_input_tokens >= 0),
  -- Total tokens billed by the embeddings provider; null when it does not report them.
  ADD COLUMN embedding_input_tokens integer CHECK (embedding_input_tokens >= 0);
