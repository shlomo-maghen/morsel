const ABBREVIATIONS = new Set([
  'dr.',
  'mr.',
  'mrs.',
  'ms.',
  'prof.',
  'sr.',
  'jr.',
  'st.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'no.',
  'fig.',
  'vol.',
  'inc.',
  'ltd.',
  'co.',
  'ca.',
  'c.',
  'u.s.',
  'u.k.',
  'u.n.',
  'a.d.',
  'b.c.',
]);

const CLOSING_PUNCT = new Set(['"', '”', "'", '’', ')', ']']);

function cleanParagraph(raw: string): string {
  return raw
    .trim()
    .replace(/^\s*(?:[-*•]\s+|\d+[\.\)]\s+)/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(?<!\w)\*(.+?)\*(?!\w)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitParagraphIntoSentences(paragraph: string): string[] {
  const results: string[] = [];
  let start = 0;

  for (let i = 0; i < paragraph.length; i++) {
    const ch = paragraph[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;

    // Skip ellipsis ("..." or "..")
    if (ch === '.' && (paragraph[i + 1] === '.' || paragraph[i - 1] === '.')) {
      continue;
    }

    // Consume any immediately trailing closing quote/bracket
    let end = i;
    while (end + 1 < paragraph.length && CLOSING_PUNCT.has(paragraph[end + 1])) {
      end++;
    }

    // End of paragraph
    if (end + 1 >= paragraph.length) {
      break;
    }

    // Require whitespace after sentence terminator
    if (paragraph[end + 1] !== ' ') continue;

    // Look ahead past spaces and opening quotes/parens
    let nextIdx = end + 2;
    while (
      nextIdx < paragraph.length &&
      (paragraph[nextIdx] === ' ' ||
        paragraph[nextIdx] === '"' ||
        paragraph[nextIdx] === '“' ||
        paragraph[nextIdx] === '(' ||
        paragraph[nextIdx] === "'")
    ) {
      nextIdx++;
    }
    const nextChar = paragraph[nextIdx];
    if (!nextChar) continue;

    // Sentence starts with an uppercase letter or digit
    const startsNewSentence =
      (nextChar >= 'A' && nextChar <= 'Z') || (nextChar >= '0' && nextChar <= '9');
    if (!startsNewSentence) continue;

    if (ch === '.') {
      const segment = paragraph.slice(start, i + 1);
      const lastToken = segment.split(/\s+/).pop()?.toLowerCase().replace(/^["“'(\[]+/, '') ?? '';
      if (ABBREVIATIONS.has(lastToken)) continue;
      // Single initial like "J." or "A."
      if (/^[a-z]\.$/.test(lastToken)) continue;
      // Multi-dot acronym like "U.S.A." or "Ph.D."
      if (/^([a-z]+\.){2,}$/.test(lastToken)) continue;
      // Decimal number like "3.14" (already wouldn't have a space, but guard numbered items like "1.")
      if (/^\d+\.$/.test(lastToken)) continue;
    }

    const candidate = paragraph.slice(start, end + 1).trim();
    if (candidate.length > 0) {
      results.push(candidate);
      start = end + 2;
      i = end;
    }
  }

  const tail = paragraph.slice(start).trim();
  if (tail) {
    results.push(tail);
  }

  return results;
}

/**
 * Splits a bot response into individual readable sentences while preserving
 * all content (including short sentences like "Yes, exactly.").
 */
export function splitIntoSentences(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const paragraphs = trimmed
    .split(/\r?\n+/)
    .map(cleanParagraph)
    .filter(Boolean);

  const sentences: string[] = [];
  for (const para of paragraphs) {
    sentences.push(...splitParagraphIntoSentences(para));
  }
  return sentences;
}
