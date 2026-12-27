// Splits rendered paragraph pieces into quoted and unquoted runs for quote
// colouring while preserving concatenated text, italic flags, and the exact
// labelAfterQ attachment point (after the quote's closing mark). Handles
// straight double quotes and curly double quotes; apostrophes are ignored.

export interface QuoteSegmentInput {
  text: string;
  italic: boolean;
  labelAfterQ: number | null;
}

export interface QuoteSegmentOutput {
  text: string;
  italic: boolean;
  quoted: boolean;
  labelAfterQ: number | null;
}

export function segmentParagraphQuotes(
  paragraphs: readonly (readonly QuoteSegmentInput[])[],
): QuoteSegmentOutput[][] {
  return paragraphs.map((pieces) => {
    const out: QuoteSegmentOutput[] = [];
    let quoteClose: string | null = null;
    for (const piece of pieces) {
      let start = 0;
      let runQuoted: boolean | null = null;
      const flush = (end: number) => {
        if (end > start) {
          out.push({
            text: piece.text.slice(start, end),
            italic: piece.italic,
            quoted: runQuoted === true,
            labelAfterQ: null,
          });
        }
        start = end;
      };
      for (let i = 0; i < piece.text.length; i += 1) {
        const ch = piece.text[i];
        let charQuoted = quoteClose !== null;
        if (quoteClose === null) {
          if (ch === '"') {
            quoteClose = '"';
            charQuoted = true;
          } else if (ch === "“") {
            quoteClose = "”";
            charQuoted = true;
          }
        } else if (ch === quoteClose) {
          quoteClose = null;
        }
        if (runQuoted === null) {
          runQuoted = charQuoted;
          start = i;
        } else if (charQuoted !== runQuoted) {
          flush(i);
          runQuoted = charQuoted;
          start = i;
        }
      }
      flush(piece.text.length);
      if (piece.labelAfterQ !== null) {
        const last = out[out.length - 1];
        if (last) {
          last.labelAfterQ = piece.labelAfterQ;
        } else {
          out.push({
            text: "",
            italic: piece.italic,
            quoted: false,
            labelAfterQ: piece.labelAfterQ,
          });
        }
      }
    }
    return out;
  });
}
