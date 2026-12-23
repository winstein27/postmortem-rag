import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import {
  answerQuestion,
  type Answer,
  type AnswerDeps,
} from "../answer/answer-question.js";
import { UncitedAnswerError } from "../answer/parse-answer.js";
import {
  InvalidLlmResponseError,
  LlmRefusalError,
  LlmTruncatedError,
} from "../llm/llm-provider.js";

const MAX_QUESTION_LENGTH = 500;

const askBodySchema = z.object({
  question: z.string().trim().min(1).max(MAX_QUESTION_LENGTH),
});

export interface AskResponse {
  answered: boolean;
  answer: string | null;
  sources: {
    n: number;
    title: string;
    section: string | null;
    url: string;
    excerpt: string;
  }[];
}

/** The LLM replied, but not with an answer that can be shown. */
const UNUSABLE_ANSWER_ERRORS = [
  LlmRefusalError,
  LlmTruncatedError,
  InvalidLlmResponseError,
  UncitedAnswerError,
];

/**
 * The query API. Does not listen, so tests can inject requests. Errors are logged
 * in full; the client gets only a code and a generic message.
 */
export function buildServer(
  deps: AnswerDeps,
  { logger = false } = {},
): FastifyInstance {
  const app = Fastify({ logger });

  // Only errors raised before the handler reach this one, such as malformed JSON,
  // so their status code is Fastify's own.
  app.setErrorHandler<Error & { statusCode?: number }>(
    (err, request, reply) => {
      const status = err.statusCode ?? 500;
      if (status < 500) {
        return reply
          .code(status)
          .send({ error: "invalid_request", message: err.message });
      }
      request.log.error(err);
      return reply.code(500).send(INTERNAL_ERROR);
    },
  );

  app.post("/ask", async (request, reply) => {
    const body = askBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        error: "invalid_request",
        message: z.prettifyError(body.error),
      });
    }

    try {
      return toResponse(await answerQuestion(body.data.question, deps));
    } catch (err) {
      // Handled here: a provider's error may carry the provider's own status code
      // (a 401 for our key), which must not become ours.
      request.log.error(err);
      if (UNUSABLE_ANSWER_ERRORS.some((type) => err instanceof type)) {
        return reply.code(502).send({
          error: "unusable_answer",
          message: "The language model did not return a usable answer.",
        });
      }
      return reply.code(500).send(INTERNAL_ERROR);
    }
  });

  return app;
}

const INTERNAL_ERROR = {
  error: "internal_error",
  message: "Something went wrong. Try again later.",
};

function toResponse(answer: Answer): AskResponse {
  if (!answer.answered) {
    return { answered: false, answer: null, sources: [] };
  }
  return {
    answered: true,
    answer: answer.text,
    sources: answer.sources.map(({ n, chunk }) => ({
      n,
      title: chunk.title,
      section: chunk.sectionTitle,
      url: chunk.url,
      excerpt: chunk.content,
    })),
  };
}
