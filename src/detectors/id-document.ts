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
 * Words that mark a nearby identity document even when the number is not right behind them: table
 * layouts ("Dokumentenart: Reisepass  Dokumentennummer: …"), labels split by other fields, and the
 * multilingual headers of a passport data page ("Pass-Nr./Passport No./Passeport N°").
 */
const NEAR_KEYWORD = new RegExp(
  `${WORD_START}(?:Personalausweis|Identitätsausweis|Ausweis|Reisepass|Reisedokument|Pass(?=[\\- ]?(?:Nr|Nummer))|Passeport|Passport)`,
  'iu',
);
/** How far before the number a near keyword may stand (about two short table lines). */
const NEAR_WINDOW = 80;
/**
 * German document form: nine characters from the serial alphabet, starting with a letter, at least one digit.
 * After the first character an `O` also counts, as OCR often reads the digit 0 as the letter.
 */
const DE_FORM = new RegExp(
  `${WORD_START}(?<id>(?=[A-Z0-9]{0,8}[0-9])[CFGHJKLMNPRTVWXYZ][0-9CFGHJKLMNPRTVWXYZO]{8})(?!${WORD}|[\\/\\-]|\\.[0-9])`,
  'dgu',
);
/**
 * The row of a passport data page (ICAO Doc 9303): document type `P`, code of the issuing state (`D`,
 * `UTO`), then the number, of any letters (a misread letter must not leak it) with at least one digit.
 */
const PASSPORT_ROW = new RegExp(
  `${WORD_START}P[ \\t<]{1,3}(?:D|[A-Z]{3})[ \\t]+(?<id>(?=[A-Z0-9]{0,8}[0-9])[A-Z0-9]{8,9})(?!${WORD}|[\\/\\-]|\\.[0-9])`,
  'dgu',
);
/** The number as printed, with an OCR `O` read back as the digit 0 (for the check digit). */
const asDigits = (number: string): string => number.charAt(0) + number.slice(1).replaceAll('O', '0');

/**
 * Numbers of identity documents: Personalausweis, Reisepass and Führerschein (Germany and Austria).
 *
 * Only after a context word, since the numbers have no form that tells them apart from other references.
 * A number in the German document form (nine characters, serial alphabet) also counts when a context word
 * stands up to {@link NEAR_WINDOW} characters before it, as in tables and on passport data pages.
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
    for (const { value: number, offset } of matchAll(DE_FORM, text, 'id')) {
      const taken = entities.some((e) => e.offset < offset + number.length && offset < e.offset + e.value.length);
      if (taken || !NEAR_KEYWORD.test(text.slice(Math.max(0, offset - NEAR_WINDOW), offset))) {
        continue;
      }
      const after = SEPARATE_CHECK_DIGIT.exec(text.slice(offset + number.length, offset + number.length + 3))?.[0];
      const withCheck = after !== undefined && isValidDeDocumentNumber(`${asDigits(number)}${after.trim()}`);
      const value = withCheck ? `${number}${after}` : number;
      entities.push(
        createEntity({
          type: EntityType.IdDocument,
          value,
          offset,
          confidence: withCheck ? 1 : 0.8,
          detector: 'id_document',
        }),
      );
    }

    for (const { value, offset } of matchAll(PASSPORT_ROW, text, 'id')) {
      const taken = entities.some((e) => e.offset < offset + value.length && offset < e.offset + e.value.length);
      if (taken || !NEAR_KEYWORD.test(text.slice(Math.max(0, offset - NEAR_WINDOW), offset))) {
        continue;
      }
      entities.push(
        createEntity({ type: EntityType.IdDocument, value, offset, confidence: 0.8, detector: 'id_document' }),
      );
    }

    return entities.sort((a, b) => a.offset - b.offset);
  }
}
