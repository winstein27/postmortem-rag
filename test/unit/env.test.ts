import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseEnv } from "../../src/config/env.js";

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  SQS_QUEUE_URL: "http://localhost:9324/000000000000/postmortem-ingest",
};

describe("parseEnv", () => {
  it("accepts the minimal configuration and applies defaults", () => {
    const env = parseEnv(base);
    assert.equal(env.AWS_REGION, "us-east-1");
    assert.equal(env.NODE_ENV, "development");
    assert.equal(env.SQS_ENDPOINT, undefined);
  });

  it("listens on 127.0.0.1:3000 by default", () => {
    const env = parseEnv(base);
    assert.equal(env.HOST, "127.0.0.1");
    assert.equal(env.PORT, 3000);
  });

  it("reads PORT as a number and rejects an invalid one", () => {
    assert.equal(parseEnv({ ...base, PORT: "8080" }).PORT, 8080);
    for (const PORT of ["abc", "0", "70000", ""]) {
      assert.throws(() => parseEnv({ ...base, PORT }));
    }
  });

  it("keeps SQS_ENDPOINT when set (local ElasticMQ)", () => {
    const env = parseEnv({ ...base, SQS_ENDPOINT: "http://localhost:9324" });
    assert.equal(env.SQS_ENDPOINT, "http://localhost:9324");
  });

  it("treats an empty SQS_ENDPOINT as unset (production)", () => {
    const env = parseEnv({ ...base, SQS_ENDPOINT: "" });
    assert.equal(env.SQS_ENDPOINT, undefined);
  });

  it("rejects an invalid SQS_ENDPOINT", () => {
    assert.throws(() => parseEnv({ ...base, SQS_ENDPOINT: "not-a-url" }));
  });

  it("leaves VOYAGE_API_KEY optional", () => {
    assert.equal(parseEnv(base).VOYAGE_API_KEY, undefined);
  });

  it("keeps VOYAGE_API_KEY when set", () => {
    const env = parseEnv({ ...base, VOYAGE_API_KEY: "test-key" });
    assert.equal(env.VOYAGE_API_KEY, "test-key");
  });

  it("treats an empty VOYAGE_API_KEY as unset", () => {
    assert.equal(
      parseEnv({ ...base, VOYAGE_API_KEY: "" }).VOYAGE_API_KEY,
      undefined,
    );
  });

  it("leaves ANTHROPIC_API_KEY optional and treats an empty one as unset", () => {
    assert.equal(parseEnv(base).ANTHROPIC_API_KEY, undefined);
    assert.equal(
      parseEnv({ ...base, ANTHROPIC_API_KEY: "" }).ANTHROPIC_API_KEY,
      undefined,
    );
  });

  it("keeps ANTHROPIC_API_KEY when set", () => {
    const env = parseEnv({ ...base, ANTHROPIC_API_KEY: "test-key" });
    assert.equal(env.ANTHROPIC_API_KEY, "test-key");
  });

  it("rejects an invalid SQS_QUEUE_URL", () => {
    assert.throws(() =>
      parseEnv({ ...base, SQS_QUEUE_URL: "postmortem-ingest" }),
    );
  });

  it("requires DATABASE_URL and SQS_QUEUE_URL", () => {
    assert.throws(() => parseEnv({ SQS_QUEUE_URL: base.SQS_QUEUE_URL }));
    assert.throws(() => parseEnv({ DATABASE_URL: base.DATABASE_URL }));
  });
});
