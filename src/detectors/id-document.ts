import type { Detector } from '../detector.js';
import { createEntity, type Entity } from '../entity.js';
import { EntityType } from '../entity-type.js';
import { matchAll, WORD, WORD_START } from '../internal/pcre.js';
import { isValidDeDocumentNumber } from '../validators/de-document-number.js';

/** Words that introduce the number of an identity card, passport or driving licence (DE, AT). */
const KEYWORD = String.raw`(?:Personalausweis|Identitätsausweis|Ausweis|Reisepass|Pass(?=[\- ]?(?:Nr|Nummer))|Führerschein|Fuehrerschein|Lenk(?:er)?berechtigung)`;
const SUFFIX = String.raw`(?:s?[\- ]?(?:Nummer|Nr\.?|No\.?))?`;
/** Spaces, an optional "lautet", ":" or "#", and at most one line break (label above the value). */
const SEPARATOR = String.raw`[ \t]*(?:(?:lautet|ist)[ \t]+)?[:#]?[ \t]*(?:\n[ \t]*)?`;
/** One letter may be set apart from its digits ("U 5520817"). Upper case is checked below (the flag "i" is for the keyword). */
const NUMBER = String.raw`(?<id>[A-Z] [0-9]{6,8}|[A-Z0-9]{6,12})(?!${WORD}|[\/\-]|\.[0-9])`;

const PATTERN = new RegExp(`${WORD_START}${KEYWORD}${SUFFIX}${SEPARATOR}${NUMBER}`, 'dgiu');
const SEPARATE_CHECK_DIGIT = new RegExp(`^ [0-9](?!${WORD})`, 'u');
const MIN_DIGITS = 2;

/**
 * Numbers of identity documents: Personalausweis, Reisepass and Führerschein (Germany and Austria).
 *
 * Only after a context word, since the numbers have no form that tells them apart from other references.
 * A matching German check digit (7-3-1) raises the confidence to 1; a wrong one does not drop the finding,
 * so a misread digit cannot leak the number.
 */
export class IdDocumentDetector implements Detector {
  readonly name = 'id_document';

  detect(text: string): Entity[] {
    const entities: Entity[] = [];
    for (const { value: number, offset } of matchAll(PATTERN, text, 'id')) {
      if (number !== number.toUpperCase() || number.replace(/[^0-9]/g, '').length < MIN_DIGITS) {
        continue;
      }
      const after = SEPARATE_CHECK_DIGIT.exec(text.slice(offset + number.length, offset + number.length + 3))?.[0];
      const withCheck = after !== undefined && isValidDeDocumentNumber(`${number}${after.trim()}`);
      const value = withCheck ? `${number}${after}` : number;
      const confidence = withCheck || isValidDeDocumentNumber(number) ? 1 : 0.9;
      entities.push(createEntity({ type: EntityType.IdDocument, value, offset, confidence, detector: 'id_document' }));
    }

    return entities;
  }
}
