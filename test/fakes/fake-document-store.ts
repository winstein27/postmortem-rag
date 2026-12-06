import type {
  DocumentState,
  DocumentStore,
  StoredChunk,
  StoredDocument,
} from "../../src/db/document-store.js";

/**
 * In-memory DocumentStore. `findState` returns `state` for any URL and records the
 * URL; `replace` records its arguments and returns `replaceResult`.
 */
export class FakeDocumentStore implements DocumentStore {
  state: DocumentState | undefined;
  replaceResult: "replaced" | "unchanged" = "replaced";
  readonly lookedUp: string[] = [];
  readonly replaced: { document: StoredDocument; chunks: StoredChunk[] }[] = [];

  async findState(url: string): Promise<DocumentState | undefined> {
    this.lookedUp.push(url);
    return this.state;
  }

  async replace(
    document: StoredDocument,
    chunks: StoredChunk[],
  ): Promise<"replaced" | "unchanged"> {
    this.replaced.push({ document, chunks });
    return this.replaceResult;
  }
}
