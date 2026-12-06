import { createHash } from "node:crypto";
import type { ExtractedPage } from "./extracted-page.js";

/**
 * SHA-256 hex of the extracted data that is stored and chunked: title, incident date,
 * publish date, and sections. `content` is left out: it is derived from the sections.
 * Serialized as a JSON array, so the order is fixed and text cannot move between
 * fields without changing the hash. Dates count by their UTC day only.
 */
export function contentHash(
  page: Pick<
    ExtractedPage,
    "title" | "incidentDate" | "publishDate" | "sections"
  >,
): string {
  const data = [
    page.title,
    page.incidentDate ? toDay(page.incidentDate) : null,
    toDay(page.publishDate),
    page.sections.map((section) => [section.title, section.content]),
  ];
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

/** 'YYYY-MM-DD', as dates are stored. */
export function toDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}
