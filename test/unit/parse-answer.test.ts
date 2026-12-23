import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseAnswer,
  UncitedAnswerError,
} from "../../src/answer/parse-answer.js";
import { NO_ANSWER } from "../../src/answer/prompt.js";

describe("parseAnswer", () => {
  const cases: [
    name: string,
    input: string,
    text: string,
    cited: number[],
    invalid: number[],
  ][] = [
    ["one citation", "It broke [1].", "It broke [1].", [1], []],
    ["the last excerpt", "It broke [5].", "It broke [5].", [5], []],
    [
      "repeated and out of order citations, listed once in ascending order",
      "A [3]. B [1]. C [3].",
      "A [3]. B [1]. C [3].",
      [1, 3],
      [],
    ],
    ["adjacent citations", "A [1][2].", "A [1][2].", [1, 2], []],
    ["a list in one bracket", "A [1, 2].", "A [1][2].", [1, 2], []],
    ["a number after the last excerpt", "A [1]. B [6].", "A [1]. B.", [1], [6]],
    ["zero", "A [1]. B [0].", "A [1]. B.", [1], [0]],
    [
      "an invalid number next to a valid one",
      "A [7][2]. B [1, 9].",
      "A [2]. B [1].",
      [1, 2],
      [7, 9],
    ],
    ["an invalid citation at the start", "[7] A [1].", "A [1].", [1], [7]],
    ["a two-digit number", "A [1]. B [12].", "A [1]. B.", [1], [12]],
    [
      "other text in brackets",
      "It [sic] broke [1].",
      "It [sic] broke [1].",
      [1],
      [],
    ],
    ["surrounding whitespace", "\n A [1].\n", "A [1].", [1], []],
  ];
  for (const [name, input, text, cited, invalid] of cases) {
    it(`handles ${name}`, () => {
      assert.deepEqual(parseAnswer(input, 5), {
        answered: true,
        text,
        cited,
        invalid,
      });
    });
  }

  it("recognizes the no-answer sentence, with or without whitespace around it", () => {
    assert.deepEqual(parseAnswer(NO_ANSWER, 5), { answered: false });
    assert.deepEqual(parseAnswer(`\n ${NO_ANSWER} \n`, 5), { answered: false });
  });

  it("keeps a cited answer that also contains the no-answer sentence", () => {
    const text = `It broke [1]. ${NO_ANSWER}`;
    assert.deepEqual(parseAnswer(text, 5), {
      answered: true,
      text,
      cited: [1],
      invalid: [],
    });
  });

  for (const [name, input] of [
    ["has no citation", "It broke."],
    ["has only invalid citations", "It broke [6]."],
    ["adds text to the no-answer sentence", `${NO_ANSWER} Sorry.`],
  ] as const) {
    it(`throws when the answer ${name}`, () => {
      assert.throws(
        () => parseAnswer(input, 5),
        (err) => {
          assert.ok(err instanceof UncitedAnswerError);
          // The raw answer is kept, so the failure can be investigated.
          assert.equal(err.answer, input);
          return true;
        },
      );
    });
  }
});
