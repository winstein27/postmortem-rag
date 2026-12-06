import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { estimateTokens } from "../../src/ingest/estimate-tokens.js";

describe("estimateTokens", () => {
  it("counts an empty text as 0 tokens", () => {
    assert.equal(estimateTokens(""), 0);
  });

  it("counts 4 characters as 1 token", () => {
    assert.equal(estimateTokens("abcd"), 1);
  });

  it("rounds a partial token up", () => {
    assert.equal(estimateTokens("abcde"), 2);
  });

  it("counts whitespace like any other character", () => {
    assert.equal(estimateTokens("a b c d "), 2);
  });
});
