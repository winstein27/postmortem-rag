import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildUserMessage,
  NO_ANSWER,
  SYSTEM_PROMPT,
} from "../../src/answer/prompt.js";
import { retrievedChunk } from "../fakes/retrieved-chunk.js";

describe("SYSTEM_PROMPT", () => {
  it("contains the exact sentence the parser looks for", () => {
    assert.ok(SYSTEM_PROMPT.includes(NO_ANSWER));
  });
});

describe("buildUserMessage", () => {
  it("numbers the excerpts from 1 in the given order, with the question last", () => {
    const message = buildUserMessage("What failed?", [
      retrievedChunk(),
      retrievedChunk({
        title: "Gadget outage",
        incidentDate: "2024-01-02",
        sectionTitle: "Impact",
        content: "Gadgets were slow.",
      }),
    ]);

    assert.equal(
      message,
      `<excerpt n="1">
Title: Widget outage on March 3, 2025
Incident date: 2025-03-03
Section: Cause

A widget failed.
</excerpt>

<excerpt n="2">
Title: Gadget outage
Incident date: 2024-01-02
Section: Impact

Gadgets were slow.
</excerpt>

<question>
What failed?
</question>`,
    );
  });

  it("leaves out a missing incident date and section", () => {
    const message = buildUserMessage("What failed?", [
      retrievedChunk({ incidentDate: null, sectionTitle: null }),
    ]);

    assert.ok(
      message.startsWith(
        '<excerpt n="1">\nTitle: Widget outage on March 3, 2025\n\nA widget failed.\n</excerpt>',
      ),
    );
  });
});
