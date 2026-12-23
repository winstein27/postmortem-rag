# postmortem-rag

RAG over public incident postmortems (Cloudflare first): ask a question, get an answer grounded only in retrieved postmortem excerpts, with links to the sources.

Public overview, design decisions, known limitations, and roadmap: README.md. Tick the roadmap checkbox when a step is done, and update the README status line and project layout when files are added.

## Architecture

- **Producer** (`src/producer.ts`): reads `data/urls.txt` and sends one message per postmortem URL to the `postmortem-ingest` queue. Done.
- **Worker** (`src/worker.ts`): receives one message, downloads the page, extracts title, date, sections, and text, stores the document, splits it into chunks, creates embeddings, replaces the document's chunks in Postgres (pgvector), and only then deletes the message. Done: one message per receive, exponential backoff on receive errors, graceful shutdown on SIGINT/SIGTERM. Storage goes through `src/ingest/ingest-document.ts` (skips when hash and pipeline version match) and `src/db/document-store.ts` (one transaction). Needs `VOYAGE_API_KEY`; registers its pipeline version at startup.
- **DLQ**: messages that fail 3 times go to `postmortem-ingest-dlq`.
- **Query API** (`src/server.ts`, `src/api/build-server.ts`): `POST /ask` with Fastify. Embeds the question, retrieves the top 5 chunks, asks the LLM to answer only from them with `[n]` citations, and returns only the cited sources. Done, and checked by hand against the real LLM (4 questions, 2026-12-23): questions across incidents get partial lists, because the LLM sees only 5 chunks. The answer step is in `src/answer/`, the retrieval in `src/retrieval/`.
- **Evaluation**: `npm run eval` runs the golden set and prints hit rate@5, MRR, valid citations, and correct refusals.

## Local stack

- `npm run infra:up`: Postgres + pgvector (5432) and ElasticMQ (SQS API on 9324). No web UI; `npm run queue:stats` shows message counts, including the DLQ.
- Configuration comes from environment variables validated in `src/config/env.ts` (see `.env.example`). An empty `SQS_ENDPOINT` means real AWS SQS. Never hardcode endpoints, credentials, or API keys.
- Schema: numbered files in `migrations/` (`NNNN_name.sql`), applied by `npm run db:migrate` (`src/db/migrate.ts`). Never edit an applied migration; add a new one.
- `docker/postgres/init.sql` only enables the vector extension and runs only when the volume is created: after changing it, `docker compose down -v`.

## Commands

- `npm run producer`, `npm run worker`, `npm run api`, `npm run db:migrate`, `npm run smoke`, `npm run queue:stats`, `npm run search -- "question"`, `npm run ask -- "question"`
- `npm run typecheck`
- `npm run format` (Prettier, default options), `npm run format:check` (runs in CI)
- `npm run lint` (Oxlint with type-aware rules, config in `.oxlintrc.json`; runs in CI)
- `npm run test:unit` (no Docker, no network), `npm run test:watch`, `npm run test:integration` (needs the stack), `npm test` (both)

Before saying a task is done, run `npm run typecheck` and `npm run test:unit`, and report the result.

## Decisions

- Standard queue, at-least-once delivery, so the worker must be idempotent.
- Plain SQL with `pg`, no ORM.
- Embeddings: Voyage `voyage-4-large` through the official `voyageai` SDK, `vector(1024)`. The 4 series shares one vector space, so queries may later use `voyage-4-lite`.
- `pipeline_versions` table (id, embeddings model, dimensions, description); `documents.pipeline_version` references it. The worker registers its version at startup and fails if the stored model or dimensions differ. Versions are not seeded by migrations.
- `content_hash`: SHA-256 of the stored extracted data (title, dates, sections), not the raw HTML. `updated_at` is set in the upsert, only when something changed.
- Dates: `date` columns are written as `'YYYY-MM-DD'` strings (`date.toISOString().slice(0, 10)`), never as a `Date`, which `pg` sends in the local time zone; `src/db/pool.ts` reads them back as strings.
- Chunking: the rules of each pipeline version are in `docs/pipeline-versions.md` (`CHUNKING` in `src/ingest/chunk-page.ts`). Changing a rule, a number, the tokenizer, or the embeddings model means a new version and a new entry there.
- Idempotency: `documents` has one row per URL (unique) with the content hash, the pipeline version, and the extracted text; `chunks` belong to a document. Same hash and pipeline version is a no-op; otherwise the document's chunks are replaced in one transaction. The pipeline version changes with the chunking rules or the embeddings model.
- The worker receives one message at a time (`maxMessages: 1`), because the 60 s visibility timeout is sized for one message (worst case about 40 s: download 10 s, one embeddings call 30 s).
- `maxReceiveCount` 3 and long polling (20 s).
- The queue is a system boundary: messages are validated with Zod on receive.
- LLM and embeddings providers sit behind interfaces, so they can be swapped (including for a local model).
- Vector search: exact scan by cosine distance (no index), top 5, no cap per document, no maximum distance, only documents of the current pipeline version. Ties are broken by chunk id.
- LLM output is plain text with `[n]` citations, not JSON. A fixed sentence (`NO_ANSWER` in `src/answer/prompt.ts`), alone, means "not answered". Invalid citations are removed and logged; an answer with no valid citation is an error.
- English only: corpus, questions, and answers. The language of a question is not checked.
- `POST /ask` errors: 400 invalid question, 502 unusable LLM answer, 500 anything else. The client gets a generic message; details go to the log only.
- Build order: one end-to-end path first (worker, schema, extraction, chunking, embeddings, vector search, `POST /ask`), then evaluation, then hybrid search with RRF, then hardening.

## Working agreement

The rule: I own the design and the review; you write the code, including the core logic. I must be able to explain every line without you.

**Core pieces** (worker loop and failure handling; idempotency: content hash, pipeline version, transactional replace of chunks; chunking; provider interfaces; retrieval SQL: vector search, full-text search, RRF; prompts and citation parsing; evaluation metrics; the `ExtractedPage` type). For each one:

1. I give you the design decision, the reason, and the behaviors that matter (especially failure cases). Do not make a design decision I did not give you: ask, or propose it in the plan.
2. You start in plan mode: read the code, then propose the contract (signatures and types), the steps, and the test list. Flag every choice I did not make. Wait for my OK.
3. You write the tests first, then the implementation, following the approved plan.
4. I review the diff before it is committed. When I ask, quiz me on the code instead of explaining it.

**I write by hand:** the golden set questions and their labels, and the error analysis of the evaluation results.

**You may implement without a plan review** (still show a short plan for changes across more than one file):

- HTML extraction (`src/ingest/extract-page.ts`) with cheerio, against the `ExtractedPage` type, plus its tests
- SQL migrations and the migration runner (I review the schema before it is applied)
- Provider adapters: the SDK calls behind the interfaces, batching, timeouts
- Fastify server scaffolding, route wiring, request/response validation
- The eval runner around the metric functions: loading the golden set, running the queries, printing the table, writing the results file
- Logging (Pino), CI (GitHub Actions), lint and formatting, scripts, Docker and config
- English polish of the README and comments

**How to work:**

- For changes across more than one file, show a short plan first and wait for my OK.
- Keep changes small and explain each one in plain terms. Do not commit; suggest a Conventional Commits message.
- Ask before adding a dependency. Pre-approved: `cheerio`, `fastify`, `pino`.
- Tests use `node:test` and `node:assert/strict` with `tsx`. Unit tests need no network or Docker: HTTP calls go to a local `node:http` server or a fake provider.
- Test fixtures must not contain real postmortem text (the texts are never committed). Use small synthetic HTML that mirrors the Cloudflare blog structure.
- No code, prompts, or data from other projects go into this repository.
- TypeScript strict mode, ESM. Everything in the repository is written in American English: code, identifiers, comments, log and error messages, test names, docs, config, and commit messages.
