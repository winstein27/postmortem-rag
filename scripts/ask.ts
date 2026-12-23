// Answers a question from the stored postmortems: npm run ask -- "What caused ...?"
import { answerQuestion } from "../src/answer/answer-question.js";
import { createAnswerDeps } from "../src/answer/create-answer-deps.js";
import { env } from "../src/config/env.js";
import { pool } from "../src/db/pool.js";

const question = process.argv.slice(2).join(" ").trim();
if (!question) {
  throw new Error('Usage: npm run ask -- "your question"');
}

try {
  const answer = await answerQuestion(question, createAnswerDeps(pool, env));
  if (answer.answered) {
    console.log(`${answer.text}\n`);
    for (const { n, chunk } of answer.sources) {
      console.log(
        `[${n}] ${chunk.title} (${chunk.sectionTitle ?? "no section"})\n    ${chunk.url}`,
      );
    }
  } else {
    console.log("The postmortems do not answer this question.");
  }
} finally {
  await pool.end();
}
