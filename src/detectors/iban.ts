import type { Detector, Validator } from '../detector.js';
import { createEntity, type Entity } from '../entity.js';
import { EntityType } from '../entity-type.js';
import { DIGIT, matchAll, WORD_END, WORD_START } from '../internal/pcre.js';
import { isValidIban } from '../validators/iban.js';

const GAP = String.raw`(?: |[ \t]*\n[ \t]*)?`;
const PATTERN = new RegExp(
  `${WORD_START}[A-Z]{2}${DIGIT}{2}(?:${GAP}[A-Z0-9]{4}){2,7}(?:${GAP}[A-Z0-9]{1,3})?${WORD_END}`,
  'gu',
);
/** PHP matches this without /u: ASCII whitespace. */
const LAST_GROUP = /^([^]*[^\t\n\v\f\r ])[\t\n\v\f\r ]+[^\t\n\v\f\r ]+$/;

/** IBAN lengths of the DACH countries; AT and DE have digits only after the check digits. */
const DACH_LENGTH: Readonly<Record<string, number>> = { AT: 20, DE: 22, CH: 21, LI: 21 };
const DIGITS_ONLY = new Set(['AT', 'DE']);
/** Confidence of an IBAN-shaped value whose checksum or length does not fit (an OCR slip, a typo). */
export const INVALID_IBAN_CONFIDENCE = 0.6;

/**
 * Whether a candidate without a valid checksum still looks like a DACH IBAN: country AT, DE, CH or LI, length
 * at most one character off, AT and DE digits only. Such a value is an account number with a slip (OCR dropped
 * or misread a digit, a typo in the letter) and is still personal data: fail closed.
 */
function looksLikeDachIban(candidate: string): boolean {
  const compact = candidate.replace(/\s+/gu, '');
  const country = compact.slice(0, 2);
  const length = DACH_LENGTH[country];
  if (length === undefined || Math.abs(compact.length - length) > 1) {
    return false;
  }

  return !DIGITS_ONLY.has(country) || /^\d+$/u.test(compact.slice(2));
}

export class IbanDetector implements Detector {
  readonly name = 'iban';
  readonly #validator: Validator;

  constructor(options: { validator?: Validator } = {}) {
    this.#validator = options.validator ?? isValidIban;
  }

  detect(text: string): Entity[] {
    const entities: Entity[] = [];
    for (const { value: candidate, offset } of matchAll(PATTERN, text)) {
      const value = this.#longestValidPrefix(candidate);
      if (value !== null) {
        entities.push(createEntity({ type: EntityType.Iban, value, offset, confidence: 1, detector: 'iban' }));
        continue;
      }
      const shaped = this.#longestPlausiblePrefix(candidate);
      if (shaped !== null) {
        entities.push(
          createEntity({
            type: EntityType.Iban,
            value: shaped,
            offset,
            confidence: INVALID_IBAN_CONFIDENCE,
            detector: 'iban',
          }),
        );
      }
    }

    return entities;
  }

  /**
   * The greedy pattern may swallow a following uppercase token ("... 3201 BIC"), also from the next line.
   * Drop trailing whitespace-separated groups until the checksum matches.
   */
  /** Like #longestValidPrefix(), for a value that only looks like a DACH IBAN (see looksLikeDachIban()). */
  #longestPlausiblePrefix(candidate: string): string | null {
    for (;;) {
      if (looksLikeDachIban(candidate)) {
        return candidate;
      }
      const shorter = LAST_GROUP.exec(candidate)?.[1];
      if (shorter === undefined) {
        return null;
      }
      candidate = shorter;
    }
  }

  #longestValidPrefix(candidate: string): string | null {
    for (;;) {
      if (this.#validator(candidate)) {
        return candidate;
      }
      const shorter = LAST_GROUP.exec(candidate)?.[1];
      if (shorter === undefined) {
        return null;
      }
      candidate = shorter;
    }
  }
}
