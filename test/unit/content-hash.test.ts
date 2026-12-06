import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { contentHash } from "../../src/ingest/content-hash.js";
import type { ExtractedPage } from "../../src/ingest/extracted-page.js";

// Synthetic page, no real postmortem text.
const page: ExtractedPage = {
  title: "Widget outage on March 3, 2025",
  incidentDate: new Date(Date.UTC(2025, 2, 3)),
  publishDate: new Date(Date.UTC(2025, 2, 4)),
  sections: [
    { title: "", content: "Intro." },
    { title: "Cause", content: "A widget failed." },
  ],
  content: "\n\nIntro.\n\nCause\n\nA widget failed.",
};

describe("contentHash", () => {
  it("gives the same 64-character hex hash for the same page", () => {
    const hash = contentHash(page);

    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(contentHash(structuredClone(page)), hash);
  });

  const changes: [string, Partial<ExtractedPage>][] = [
    ["the title", { title: "Gadget outage on March 3, 2025" }],
    ["the incident date", { incidentDate: new Date(Date.UTC(2025, 2, 2)) }],
    ["a missing incident date", { incidentDate: undefined }],
    ["the publish date", { publishDate: new Date(Date.UTC(2025, 2, 5)) }],
    [
      "a section title",
      {
        sections: [
          { title: "", content: "Intro." },
          { title: "Root cause", content: "A widget failed." },
        ],
      },
    ],
    [
      "a section content",
      {
        sections: [
          { title: "", content: "Intro." },
          { title: "Cause", content: "Two widgets failed." },
        ],
      },
    ],
    [
      "the section order",
      {
        sections: [
          { title: "Cause", content: "A widget failed." },
          { title: "", content: "Intro." },
        ],
      },
    ],
  ];

  for (const [name, change] of changes) {
    it(`changes with ${name}`, () => {
      assert.notEqual(contentHash({ ...page, ...change }), contentHash(page));
    });
  }

  it("ignores the content, which is derived from the sections", () => {
    const changed: ExtractedPage = { ...page, content: "something else" };

    assert.equal(contentHash(changed), contentHash(page));
  });

  it("depends on the day of a date, not its time", () => {
    const later = { ...page, publishDate: new Date(Date.UTC(2025, 2, 4, 15)) };

    assert.equal(contentHash(later), contentHash(page));
  });

  it("does not let text move between fields", () => {
    const a = {
      ...page,
      sections: [{ title: "A", content: "B C" }],
    };
    const b = {
      ...page,
      sections: [{ title: "A B", content: "C" }],
    };

    assert.notEqual(contentHash(a), contentHash(b));
  });
});
