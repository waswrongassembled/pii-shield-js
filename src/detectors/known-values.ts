import type { Detector } from '../detector.js';
import { createEntity, type Entity } from '../entity.js';
import { type EntityType, isEntityType } from '../entity-type.js';
import { fold } from '../internal/fold.js';
import { codePointLength, SPACE, SPACE_CHARS } from '../internal/pcre.js';

/** A value the caller already knows to be personal data, e.g. the account holder's name. */
export interface KnownValue {
  readonly value: string;
  readonly type: EntityType;
}

/** The `detector` of entities found from known values; they are exempt from the allowlist. */
export const KNOWN_VALUES_DETECTOR = 'known-values';

const UMLAUTS: Readonly<Record<string, string>> = { ä: 'a', ö: 'o', ü: 'u' };
const SYNTAX = /[\\^$.*+?()[\]{}|/]/gu;
/** Word boundaries of known values. Unlike elsewhere "_" separates: "Scan_Erika Beispiel_2026". */
const BOUNDARY_BEFORE = String.raw`(?<![\p{L}\p{N}\p{Mn}])`;
const BOUNDARY_AFTER = String.raw`(?![\p{L}\p{N}\p{Mn}])`;
const LIST_MESSAGE = 'knownValues must be a list of { value, type } objects.';

interface Needle {
  readonly pattern: RegExp;
  readonly type: EntityType;
}

/**
 * Finds values the caller passes per call (names of the account holder, their customer numbers, ...)
 * wherever they occur as whole words:
 *
 * - case-insensitive (Unicode), so "MÜLLER" and "müller" match "Müller"
 * - umlauts in either spelling: "Müller" also matches "Mueller" and a decomposed "Müller", and
 *   "Mueller" matches "Müller"; "ß" and "ss" match each other
 * - only whole words: "Ali" does not match in "Alibi" or "Kalium"; "_" separates words
 * - between the words of a value: any whitespace (also a line break), hyphens and punctuation may differ
 * - a word divided at a line end ("Bei-\nspiel") and invisible characters in the text do not matter
 * - number-like values (IBAN, phone, customer number) match however their characters are grouped
 *
 * The values are held only by this instance (never stored, learned or logged); validation errors never
 * contain them, and the detector serializes and inspects as `{ name, count }`.
 */
export class KnownValuesDetector implements Detector {
  static readonly MAX_VALUES = 500;
  static readonly MIN_LENGTH = 2;
  static readonly MAX_LENGTH = 200;

  readonly name = KNOWN_VALUES_DETECTOR;
  readonly #needles: readonly Needle[];

  /** @throws TypeError on invalid input; the message never contains a value */
  constructor(values: Iterable<KnownValue>) {
    if (typeof (values as unknown as { [Symbol.iterator]?: unknown } | null)?.[Symbol.iterator] !== 'function') {
      throw new TypeError(LIST_MESSAGE);
    }
    const needles = new Map<string, Needle>();
    let count = 0;
    for (const item of values as Iterable<unknown>) {
      if (++count > KnownValuesDetector.MAX_VALUES) {
        throw new TypeError(`knownValues accepts at most ${String(KnownValuesDetector.MAX_VALUES)} values.`);
      }
      const { value, type } = checked(item);
      const key = `${type}\0${value.toLowerCase()}`;
      if (!needles.has(key)) {
        needles.set(key, {
          pattern: new RegExp(`${BOUNDARY_BEFORE}(?:${pattern(value)})${BOUNDARY_AFTER}`, 'giu'),
          type,
        });
      }
    }
    this.#needles = [...needles.values()];
  }

  /** Number of distinct values. */
  get size(): number {
    return this.#needles.length;
  }

  detect(text: string): Entity[] {
    const entities: Entity[] = [];
    const folded = fold(text);
    for (const { pattern, type } of this.#needles) {
      for (const match of folded.text.matchAll(pattern)) {
        const [start, end] = folded.original(match.index, match.index + match[0].length);
        entities.push(
          createEntity({
            type,
            value: text.slice(start, end),
            offset: start,
            confidence: 1,
            detector: KNOWN_VALUES_DETECTOR,
          }),
        );
      }
    }

    return entities;
  }

  toJSON(): { name: string; count: number } {
    return { name: this.name, count: this.size };
  }

  toString(): string {
    return `KnownValuesDetector(${String(this.size)} values)`;
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return this.toString();
  }
}

function checked(item: unknown): { value: string; type: EntityType } {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    throw new TypeError(LIST_MESSAGE);
  }
  const { value, type } = item as { value?: unknown; type?: unknown };
  if (typeof value !== 'string') {
    throw new TypeError('Each known value must be a string.');
  }
  if (typeof type !== 'string' || !isEntityType(type)) {
    throw new TypeError('Each known value needs a built-in entity type.');
  }
  const trimmed = value.normalize('NFC').trim();
  const length = codePointLength(trimmed);
  if (length < KnownValuesDetector.MIN_LENGTH) {
    throw new TypeError(`Known values must be at least ${String(KnownValuesDetector.MIN_LENGTH)} characters long.`);
  }
  if (length > KnownValuesDetector.MAX_LENGTH) {
    throw new TypeError(`Known values must be at most ${String(KnownValuesDetector.MAX_LENGTH)} characters long.`);
  }

  return { value: trimmed, type };
}

/** Punctuation that may stand between the words of a value. */
const PUNCTUATION = String.raw`[\p{Pd}.,;:'’/()&_]`;
/**
 * Spaces and up to four punctuation marks. Unambiguous (a group after the spaces starts with a mark), so a long
 * run of whitespace costs linear time.
 */
const OPTIONAL_GAP = `${SPACE}*(?:${PUNCTUATION}{1,2}${SPACE}*){0,2}`;
const GAP = `(?=${SPACE}|${PUNCTUATION})${OPTIONAL_GAP}`;
/** Between the characters of a number-like value: "0664/123 45 67", "AT61 1904 ...". */
const IDENTIFIER_GAP = String.raw`[${SPACE_CHARS}\p{Pd}./_()]{0,3}`;
/** What a gap stands in for. Any other character of a value ("@", "+", "#") must be in the text as well. */
const PHRASE_SEPARATORS = new RegExp(String.raw`[${SPACE_CHARS}\p{Pd}.,;:'’/()&_]+`, 'gu');
const IDENTIFIER_SEPARATORS = new RegExp(String.raw`[${SPACE_CHARS}\p{Pd}./_()]+`, 'gu');
/** A word divided at the end of a line. */
const HYPHENATION = String.raw`(?:[\-‐]\r?\n[ \t]*)?`;
const WORDS = /[\p{L}\p{M}\p{N}]+/gu;
const MIN_IDENTIFIER_DIGITS = 4;

/**
 * Regex source for one value. Between its words, spaces, hyphens and punctuation may differ (they stay
 * optional where the value has none of its own spaces); words allow the spellings of umlauts and ß. A value
 * that is mostly digits (IBAN, phone or customer number) matches however its characters are grouped.
 * Punctuation before and after the value belongs to the match when the text has it too.
 */
function pattern(value: string): string {
  const words = Array.from(value.matchAll(WORDS));
  const first = words[0];
  const last = words.at(-1);
  if (first === undefined || last === undefined) {
    return escape(value);
  }
  const lead = value.slice(0, first.index).trim();
  const trail = value.slice(last.index + last[0].length).trim();

  return `${optional(lead)}${isIdentifier(words) ? identifier(value, words) : phrase(value, words)}${optional(trail)}`;
}

function isIdentifier(words: readonly RegExpExecArray[]): boolean {
  const characters = words.map((w) => w[0]).join('');
  const digits = characters.replace(/\P{Nd}/gu, '').length;

  return digits >= MIN_IDENTIFIER_DIGITS && digits * 2 >= characters.length;
}

function identifier(value: string, words: readonly RegExpExecArray[]): string {
  return join(
    value,
    words,
    (word) => Array.from(word).join(IDENTIFIER_GAP),
    IDENTIFIER_SEPARATORS,
    () => IDENTIFIER_GAP,
  );
}

function phrase(value: string, words: readonly RegExpExecArray[]): string {
  return join(value, words, spellings, PHRASE_SEPARATORS, (between) =>
    new RegExp(SPACE, 'u').test(between) ? GAP : OPTIONAL_GAP,
  );
}

/**
 * The sources of the words with what may stand between them: a gap where the value has only separators,
 * else its other characters, literally, with an optional gap around them.
 */
function join(
  value: string,
  words: readonly RegExpExecArray[],
  source: (word: string) => string,
  separators: RegExp,
  gap: (between: string) => string,
): string {
  return words
    .map((word, i) => {
      const previous = words[i - 1];
      if (previous === undefined) {
        return source(word[0]);
      }
      const between = value.slice(previous.index + previous[0].length, word.index);
      const marks = between.replace(separators, '');
      const allowed = gap(between);

      return `${marks === '' ? allowed : `${OPTIONAL_GAP}${escape(marks)}${OPTIONAL_GAP}`}${source(word[0])}`;
    })
    .join('');
}

/** One word: literal characters and the spelling variants of umlauts and ß. */
function spellings(word: string): string {
  const chars = Array.from(word);
  const units: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i] ?? '';
    const lower = char.toLowerCase();
    const next = (chars[i + 1] ?? '').toLowerCase();
    const base = UMLAUTS[lower];
    if (base !== undefined) {
      units.push(umlaut(base));
    } else if (next === 'e' && (lower === 'a' || lower === 'o' || lower === 'u')) {
      units.push(umlaut(lower));
      i++;
    } else if (lower === 'ß' || (lower === 's' && next === 's')) {
      units.push('(?:ss|ß)');
      i += lower === 's' ? 1 : 0;
    } else {
      units.push(char);
    }
  }

  return units.join(HYPHENATION);
}

function optional(punctuation: string): string {
  return punctuation === '' ? '' : `(?:${escape(punctuation)})?`;
}

function escape(text: string): string {
  return text.replace(SYNTAX, '\\$&');
}

/** "ü", "u" + combining diaeresis or "ue" (case-insensitive through the flags). */
function umlaut(base: string): string {
  const composed = `${base}̈`.normalize('NFC');

  return `(?:${composed}|${base}\\u0308|${base}e)`;
}
