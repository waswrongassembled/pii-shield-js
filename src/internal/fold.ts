/** Characters that are not seen but split a word for a regex: soft hyphen, zero-width space and joiners, BOM. */
const INVISIBLE = /^[\u{AD}\u{200B}-\u{200D}\u{2060}\u{FEFF}]$/u;
const NEEDS_FOLDING = /[\u{AD}\u{200B}-\u{200D}\u{2060}\u{FEFF}]/u;
/** A base character with its combining marks, or a lone mark. */
const CLUSTER = /\P{M}\p{M}*|\p{M}+/gu;

export interface FoldedText {
  /** NFC without invisible characters. */
  readonly text: string;
  /** The range of the original text that the range [start, end) of `text` came from. */
  original(start: number, end: number): readonly [start: number, end: number];
}

/** What a reader sees, for matching, with the way back to the original positions. */
export function fold(text: string): FoldedText {
  if (!NEEDS_FOLDING.test(text) && text === text.normalize('NFC')) {
    return { text, original: (start, end) => [start, end] };
  }
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (const match of text.matchAll(CLUSTER)) {
    const cluster = match[0];
    if (INVISIBLE.test(cluster)) {
      continue;
    }
    for (const unit of cluster.normalize('NFC').split('')) {
      folded += unit;
      starts.push(match.index);
      ends.push(match.index + cluster.length);
    }
  }

  return { text: folded, original: (start, end) => [starts[start] ?? 0, ends[end - 1] ?? text.length] };
}
