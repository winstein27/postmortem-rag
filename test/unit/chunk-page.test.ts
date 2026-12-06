import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CHUNKING,
  chunkPage,
  embeddingInput,
  type Chunk,
  type ChunkOptions,
} from "../../src/ingest/chunk-page.js";
import type { ExtractedPage } from "../../src/ingest/extracted-page.js";

// Synthetic sections only. The fake tokenizer counts whitespace-separated words,
// so every expected split can be worked out by hand.
const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;

/**
 * Small limits keep the fixtures short: max 10 tokens, small under 3. The overlap cap
 * equals the max, so it never trims here; the overlap tests set their own cap.
 */
const options: ChunkOptions = {
  countTokens: countWords,
  maxTokens: 10,
  minTokens: 3,
  maxOverlapTokens: 10,
};

/** `n` distinct words: "p1 p2 ... pn". */
function words(n: number, tag: string): string {
  return Array.from({ length: n }, (_, i) => `${tag}${i + 1}`).join(" ");
}

type Page = Pick<ExtractedPage, "title" | "incidentDate" | "sections">;

function page(
  sections: Page["sections"],
  overrides: Partial<Omit<Page, "sections">> = {},
): Page {
  return {
    title: "Synthetic outage",
    incidentDate: new Date(Date.UTC(2025, 10, 18)),
    sections,
    ...overrides,
  };
}

function contents(chunks: Chunk[]): string[] {
  return chunks.map((chunk) => chunk.content);
}

describe("chunkPage", () => {
  describe("sections that fit", () => {
    it("makes one chunk per section, numbered from 0 across the document", () => {
      const chunks = chunkPage(
        page([
          { title: "Introduction", content: words(5, "a") },
          { title: "Impact", content: words(6, "b") },
          { title: "Timeline", content: words(4, "c") },
        ]),
        options,
      );

      assert.deepEqual(
        chunks.map((chunk) => [
          chunk.ordinal,
          chunk.sectionTitle,
          chunk.content,
        ]),
        [
          [0, "Introduction", words(5, "a")],
          [1, "Impact", words(6, "b")],
          [2, "Timeline", words(4, "c")],
        ],
      );
    });

    it("records the token count of the content", () => {
      const [chunk] = chunkPage(
        page([{ title: "Impact", content: words(7, "a") }]),
        options,
      );
      assert.equal(chunk?.tokenCount, 7);
    });

    it("keeps a section of exactly maxTokens as one chunk", () => {
      const chunks = chunkPage(
        page([{ title: "Impact", content: words(10, "a") }]),
        options,
      );
      assert.deepEqual(contents(chunks), [words(10, "a")]);
    });

    it("returns no chunks for a page with no sections", () => {
      assert.deepEqual(chunkPage(page([]), options), []);
    });

    it("skips a section whose content is blank", () => {
      const chunks = chunkPage(
        page([
          { title: "Empty", content: "  \n\n " },
          { title: "Impact", content: words(5, "a") },
        ]),
        options,
      );
      assert.deepEqual(contents(chunks), [words(5, "a")]);
    });
  });

  describe("prefix", () => {
    it("puts the title, the incident date, and the section title in the prefix, not in the content", () => {
      const [chunk] = chunkPage(
        page([{ title: "Impact", content: words(5, "a") }]),
        options,
      );
      assert.equal(
        chunk?.embeddingPrefix,
        "Title: Synthetic outage\nIncident date: 2025-11-18\nSection: Impact",
      );
      assert.equal(chunk?.content, words(5, "a"));
    });

    it("leaves out the date line when the page has no incident date", () => {
      const [chunk] = chunkPage(
        page([{ title: "Impact", content: words(5, "a") }], {
          incidentDate: undefined,
        }),
        options,
      );
      assert.equal(
        chunk?.embeddingPrefix,
        "Title: Synthetic outage\nSection: Impact",
      );
    });

    it("leaves out the section line and sets sectionTitle to null when the section has no title", () => {
      const [chunk] = chunkPage(
        page([{ title: "  ", content: words(5, "a") }]),
        options,
      );
      assert.equal(chunk?.sectionTitle, null);
      assert.equal(
        chunk?.embeddingPrefix,
        "Title: Synthetic outage\nIncident date: 2025-11-18",
      );
    });

    it("does not count the prefix against the limit", () => {
      const chunks = chunkPage(
        page([{ title: words(20, "t"), content: words(10, "a") }], {
          title: words(20, "x"),
        }),
        options,
      );
      assert.equal(chunks.length, 1);
      assert.equal(chunks[0]?.tokenCount, 10);
    });

    it("embeddingInput joins the prefix and the content with a blank line", () => {
      assert.equal(
        embeddingInput({ embeddingPrefix: "Title: T", content: "Body." }),
        "Title: T\n\nBody.",
      );
    });
  });

  describe("sections over the limit", () => {
    // Four paragraphs of 4 tokens: 16 tokens in all, over the limit of 10.
    const paragraphs = [
      words(4, "a"),
      words(4, "b"),
      words(4, "c"),
      words(4, "d"),
    ];

    it("splits at paragraph boundaries and repeats the last paragraph of each chunk at the start of the next", () => {
      const chunks = chunkPage(
        page([{ title: "Impact", content: paragraphs.join("\n\n") }]),
        options,
      );

      assert.deepEqual(contents(chunks), [
        [paragraphs[0], paragraphs[1]].join("\n\n"),
        [paragraphs[1], paragraphs[2]].join("\n\n"),
        [paragraphs[2], paragraphs[3]].join("\n\n"),
      ]);
      for (const chunk of chunks) {
        assert.equal(chunk.sectionTitle, "Impact");
        assert.ok(chunk.tokenCount <= options.maxTokens);
      }
    });

    it("skips the overlap when it would push the chunk over the limit", () => {
      const content = [words(4, "a"), words(5, "b"), words(7, "c")].join(
        "\n\n",
      );
      const chunks = chunkPage(page([{ title: "Impact", content }]), options);

      // b (5) + c (7) = 12 > 10, so the chunk with c does not start with b.
      assert.deepEqual(contents(chunks), [
        [words(4, "a"), words(5, "b")].join("\n\n"),
        words(7, "c"),
      ]);
    });

    it("breaks a paragraph over the limit at sentence ends and keeps every sentence", () => {
      const sentences = [
        `${words(4, "a")}.`,
        `${words(4, "b")}?`,
        `${words(4, "c")}!`,
      ];
      const chunks = chunkPage(
        page([{ title: "Impact", content: sentences.join(" ") }]),
        options,
      );

      assert.deepEqual(contents(chunks), [
        `${sentences[0]} ${sentences[1]}`,
        `${sentences[1]} ${sentences[2]}`,
      ]);
    });

    it("breaks a paragraph over the limit at line breaks before sentences", () => {
      const lines = [
        `${words(3, "a")}. ${words(3, "b")}`,
        words(6, "c"),
        words(4, "d"),
      ];
      const chunks = chunkPage(
        page([{ title: "Config", content: lines.join("\n") }]),
        options,
      );

      assert.deepEqual(contents(chunks), [
        lines[0],
        `${lines[1]}\n${lines[2]}`,
      ]);
    });

    it("breaks a sentence over the limit at spaces", () => {
      const chunks = chunkPage(
        page([{ title: "Impact", content: words(15, "a") }]),
        options,
      );

      for (const chunk of chunks) {
        assert.ok(chunk.tokenCount <= options.maxTokens);
      }
      // The overlap is one piece, here one word.
      assert.deepEqual(contents(chunks), [
        words(10, "a"),
        "a10 a11 a12 a13 a14 a15",
      ]);
    });

    it("keeps whole paragraphs next to the pieces of a broken one", () => {
      const content = [words(3, "a"), words(12, "b")].join("\n\n");
      const chunks = chunkPage(page([{ title: "Impact", content }]), options);

      const seen = new Set(
        chunks.flatMap((chunk) => chunk.content.split(/\s+/)),
      );
      for (const word of content.split(/\s+/)) {
        assert.ok(seen.has(word), `missing ${word}`);
      }
      for (const chunk of chunks) {
        assert.ok(chunk.tokenCount <= options.maxTokens);
      }
      assert.ok(chunks[0]?.content.startsWith(`${words(3, "a")}\n\nb1`));
    });

    it("keeps the original whitespace between paragraphs", () => {
      const content = `${words(3, "a")}\n\n\n${words(3, "b")}\n\n${words(5, "c")}`;
      const chunks = chunkPage(page([{ title: "Impact", content }]), options);

      assert.deepEqual(contents(chunks), [
        `${words(3, "a")}\n\n\n${words(3, "b")}`,
        `${words(3, "b")}\n\n${words(5, "c")}`,
      ]);
    });

    it("keeps the indentation of code broken at line breaks", () => {
      const code = "fn a() {\n    x = 1\n    y = 2\n}";
      const chunks = chunkPage(page([{ title: "Config", content: code }]), {
        ...options,
        maxTokens: 6,
      });

      assert.deepEqual(contents(chunks), [
        "fn a() {\n    x = 1",
        "    x = 1\n    y = 2",
        "    y = 2\n}",
      ]);
    });

    it("keeps a list that fits whole, without splitting it at its line breaks", () => {
      const list = ["- a1 a2", "- b1 b2", "- c1 c2", "- d1 d2"].join("\n"); // 12 tokens
      const content = `${words(4, "p")}\n\n${list}`;
      const chunks = chunkPage(page([{ title: "Impact", content }]), {
        ...options,
        maxTokens: 12,
      });

      // p + list = 16 > 12, and the overlap would not fit either.
      assert.deepEqual(contents(chunks), [words(4, "p"), list]);
    });

    it("keeps whitespace-only lines inside code broken at line breaks", () => {
      const code = "fn a() {\n    x = 1\n    \n    y = 2\n}";
      const chunks = chunkPage(page([{ title: "Config", content: code }]), {
        ...options,
        maxTokens: 6,
      });

      assert.deepEqual(contents(chunks), [
        "fn a() {\n    x = 1",
        "    x = 1\n    \n    y = 2",
        "    y = 2\n}",
      ]);
    });

    it("keeps a single token over the limit as its own chunk", () => {
      const huge = "x".repeat(50);
      // The huge word counts as 20 tokens, every other word as 1.
      const countWithHugeToken = (text: string) =>
        text
          .split(/\s+/)
          .filter(Boolean)
          .reduce((sum, word) => sum + (word === huge ? 20 : 1), 0);
      const content = `${words(3, "a")} ${huge} ${words(3, "b")}`;

      const chunks = chunkPage(page([{ title: "Impact", content }]), {
        ...options,
        countTokens: countWithHugeToken,
      });

      assert.deepEqual(contents(chunks), [words(3, "a"), huge, words(3, "b")]);
      assert.equal(chunks[1]?.tokenCount, 20);
    });
  });

  describe("overlap cap", () => {
    // Three sentences: 2 + 3 + 2 = 7 tokens.
    const sentences = "x1 x2. y1 y2 y3. z1 z2.";

    it("repeats a last paragraph within the cap whole", () => {
      const content = [words(3, "a"), words(4, "b"), words(5, "c")].join(
        "\n\n",
      );
      const chunks = chunkPage(page([{ title: "Impact", content }]), {
        ...options,
        maxOverlapTokens: 4,
      });

      assert.deepEqual(contents(chunks), [
        `${words(3, "a")}\n\n${words(4, "b")}`,
        `${words(4, "b")}\n\n${words(5, "c")}`,
      ]);
    });

    it("repeats only the trailing whole sentences that fit in the cap", () => {
      const content = `${sentences}\n\n${words(4, "q")}`; // 11 tokens
      const chunks = chunkPage(page([{ title: "Impact", content }]), {
        ...options,
        maxOverlapTokens: 5,
      });

      // y + z = 5 fits; x + y + z = 7 does not.
      assert.deepEqual(contents(chunks), [
        sentences,
        `y1 y2 y3. z1 z2.\n\n${words(4, "q")}`,
      ]);
    });

    it("repeats the trailing words when the last sentence alone is over the cap", () => {
      const paragraph = "x1 x2. y1 y2 y3 y4 y5 y6 y7.";
      const content = `${paragraph}\n\n${words(3, "q")}`; // 12 tokens
      const chunks = chunkPage(page([{ title: "Impact", content }]), {
        ...options,
        maxOverlapTokens: 4,
      });

      assert.deepEqual(contents(chunks), [
        paragraph,
        `y4 y5 y6 y7.\n\n${words(3, "q")}`,
      ]);
    });

    it("repeats the trailing whole lines of code, with their indentation", () => {
      const code = "fn a() {\n    x = 1\n    y = 2"; // 9 tokens
      const content = `${code}\n\n${words(3, "q")}`;
      const chunks = chunkPage(page([{ title: "Config", content }]), {
        ...options,
        maxOverlapTokens: 6,
      });

      assert.deepEqual(contents(chunks), [
        code,
        `    x = 1\n    y = 2\n\n${words(3, "q")}`,
      ]);
    });

    it("caps the overlap of a piece of a broken paragraph too", () => {
      // One paragraph of 12 tokens, broken into three sentences of 4.
      const paragraph = "x1 x2 x3 x4. y1 y2 y3 y4. z1 z2 z3 z4.";
      const chunks = chunkPage(
        page([{ title: "Impact", content: paragraph }]),
        {
          ...options,
          maxOverlapTokens: 2,
        },
      );

      assert.deepEqual(contents(chunks), [
        "x1 x2 x3 x4. y1 y2 y3 y4.",
        "y3 y4. z1 z2 z3 z4.",
      ]);
    });

    it("skips the overlap when the trimmed tail plus the next paragraph is over the limit", () => {
      const content = `${sentences}\n\n${words(6, "q")}`;
      const chunks = chunkPage(page([{ title: "Impact", content }]), {
        ...options,
        maxOverlapTokens: 5,
      });

      // The tail "y1 y2 y3. z1 z2." (5) + q (6) = 11 > 10.
      assert.deepEqual(contents(chunks), [sentences, words(6, "q")]);
    });

    it("has no overlap when the last word alone is over the cap", () => {
      // "W" counts as 3 tokens, every other word as 1.
      const countWithHeavyWord = (text: string) =>
        text
          .split(/\s+/)
          .filter(Boolean)
          .reduce((sum, word) => sum + (word === "W" ? 3 : 1), 0);
      const content = `a1 a2 W\n\n${words(6, "q")}`; // 5 + 6 = 11 tokens

      const chunks = chunkPage(page([{ title: "Impact", content }]), {
        ...options,
        countTokens: countWithHeavyWord,
        maxOverlapTokens: 2,
      });

      // "W" + q would fit in 10, but "W" alone is over the cap of 2.
      assert.deepEqual(contents(chunks), ["a1 a2 W", words(6, "q")]);
    });
  });

  describe("small sections", () => {
    it("joins a small section to its shorter neighbor", () => {
      const chunks = chunkPage(
        page([
          { title: "A", content: words(7, "a") },
          { title: "B", content: words(2, "b") },
          { title: "C", content: words(5, "c") },
        ]),
        options,
      );

      assert.deepEqual(
        chunks.map((chunk) => [chunk.sectionTitle, chunk.content]),
        [
          ["A", words(7, "a")],
          ["B / C", `${words(2, "b")}\n\n${words(5, "c")}`],
        ],
      );
      assert.match(chunks[1]?.embeddingPrefix ?? "", /\nSection: B \/ C$/);
    });

    it("does not merge a section of exactly minTokens", () => {
      const chunks = chunkPage(
        page([
          { title: "A", content: words(5, "a") },
          { title: "B", content: words(3, "b") },
          { title: "C", content: words(5, "c") },
        ]),
        options,
      );
      assert.deepEqual(
        chunks.map((chunk) => chunk.sectionTitle),
        ["A", "B", "C"],
      );
    });

    it("joins the previous neighbor on a tie", () => {
      const chunks = chunkPage(
        page([
          { title: "A", content: words(5, "a") },
          { title: "B", content: words(2, "b") },
          { title: "C", content: words(5, "c") },
        ]),
        options,
      );
      assert.deepEqual(
        chunks.map((chunk) => chunk.sectionTitle),
        ["A / B", "C"],
      );
    });

    it("joins the only neighbor of a small first or last section", () => {
      const chunks = chunkPage(
        page([
          { title: "A", content: words(2, "a") },
          { title: "B", content: words(6, "b") },
          { title: "C", content: words(6, "c") },
          { title: "D", content: words(1, "d") },
        ]),
        options,
      );
      assert.deepEqual(
        chunks.map((chunk) => chunk.sectionTitle),
        ["A / B", "C / D"],
      );
    });

    it("picks the shorter neighbor even when the longer one would also fit", () => {
      const chunks = chunkPage(
        page([
          { title: "A", content: words(4, "a") },
          { title: "B", content: words(2, "b") },
          { title: "C", content: words(3, "c") },
        ]),
        options,
      );
      assert.deepEqual(
        chunks.map((chunk) => chunk.sectionTitle),
        ["A", "B / C"],
      );
    });

    it("keeps a small section alone when both merges would go over the limit", () => {
      const chunks = chunkPage(
        page([
          { title: "A", content: words(9, "a") },
          { title: "B", content: words(2, "b") },
          { title: "C", content: words(9, "c") },
        ]),
        options,
      );
      assert.deepEqual(
        chunks.map((chunk) => chunk.sectionTitle),
        ["A", "B", "C"],
      );
    });

    it("keeps merging while a merged section is still small", () => {
      const chunks = chunkPage(
        page([
          { title: "A", content: words(1, "a") },
          { title: "B", content: words(1, "b") },
          { title: "C", content: words(8, "c") },
        ]),
        options,
      );
      assert.deepEqual(
        chunks.map((chunk) => chunk.sectionTitle),
        ["A / B / C"],
      );
    });

    it("uses only the titles that exist when a merged section has no title", () => {
      const chunks = chunkPage(
        page([
          { title: "", content: words(1, "a") },
          { title: "B", content: words(5, "b") },
          { title: "", content: words(7, "c") },
          { title: "", content: words(1, "d") },
        ]),
        options,
      );
      assert.deepEqual(
        chunks.map((chunk) => [
          chunk.sectionTitle,
          chunk.embeddingPrefix.includes("Section:"),
        ]),
        [
          ["B", true],
          [null, false],
        ],
      );
    });

    it("makes one chunk for a page with a single small section", () => {
      const chunks = chunkPage(
        page([{ title: "Note", content: words(1, "a") }]),
        options,
      );
      assert.deepEqual(contents(chunks), [words(1, "a")]);
    });
  });

  it("gives the same output for the same input", () => {
    const input = page([
      { title: "A", content: words(2, "a") },
      {
        title: "B",
        content: [words(4, "b"), words(4, "c"), words(4, "d")].join("\n\n"),
      },
      { title: "C", content: words(15, "e") },
    ]);
    assert.deepEqual(chunkPage(input, options), chunkPage(input, options));
  });

  it("uses a limit of 500, a small threshold of 100, and an overlap cap of 100 in chunk-v1", () => {
    assert.equal(CHUNKING.version, "chunk-v1");
    assert.equal(CHUNKING.maxTokens, 500);
    assert.equal(CHUNKING.minTokens, 100);
    assert.equal(CHUNKING.maxOverlapTokens, 100);
  });
});
