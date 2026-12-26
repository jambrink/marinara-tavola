// Shared paragraph splitter with source offsets. Pure: no I/O and no Node
// imports.
//
// Both story renderers split prose on blank lines (two or more newlines) and
// trim each paragraph. This splitter applies the same rule while carrying the
// UTF-16 offsets of each kept paragraph in the raw source, so quote spans and
// name matches map to the paragraph the reader actually sees.

export interface ParagraphSpan {
  // Zero-based paragraph number in reading order.
  index: number;
  // UTF-16 index of the first character of the trimmed paragraph text.
  start: number;
  // UTF-16 index one past the last character of the trimmed paragraph text.
  end: number;
  // The trimmed paragraph text.
  text: string;
}

const PARAGRAPH_BREAK = /\n{2,}/gu;

export function splitParagraphs(prose: string): ParagraphSpan[] {
  if (typeof prose !== "string" || prose.length === 0) return [];
  const spans: ParagraphSpan[] = [];
  let chunkStart = 0;
  for (;;) {
    PARAGRAPH_BREAK.lastIndex = chunkStart;
    const match = PARAGRAPH_BREAK.exec(prose);
    const chunkEnd = match === null ? prose.length : match.index;
    const raw = prose.slice(chunkStart, chunkEnd);
    const text = raw.trim();
    if (text.length > 0) {
      const start = chunkStart + (raw.length - raw.trimStart().length);
      spans.push({ index: spans.length, start, end: start + text.length, text });
    }
    if (match === null) break;
    chunkStart = match.index + match[0].length;
  }
  return spans;
}

// The paragraph containing a raw source offset, or null when the offset falls
// on a paragraph break or outside every kept paragraph.
export function paragraphIndexAtOffset(spans: readonly ParagraphSpan[], offset: number): number | null {
  for (const span of spans) {
    if (offset >= span.start && offset < span.end) return span.index;
  }
  return null;
}
