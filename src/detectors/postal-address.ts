import type { Detector } from '../detector.js';
import { createEntity, type Entity } from '../entity.js';
import { EntityType } from '../entity-type.js';
import { isInLetterhead } from './authority-context.js';
import { DIGIT, LINE_END, LINE_START, matchAll, WORD_END, WORD_START } from '../internal/pcre.js';

const D = DIGIT;

/** House number: "12", "12a", "12-14", "7/3", "2/3/14". */
const HOUSE_NUMBER = String.raw`${D}{1,4}[a-zA-Z]?(?:[-–]${D}{1,4}[a-zA-Z]?)?(?:\/${D}{1,4}[a-zA-Z]?)*`;
/** Austrian staircase, floor and door: "Stg. 2/Top 5", "Stiege 2, Tür 14", "2. OG". */
const UNIT = String.raw`(?:[,/]?[ \t]*(?:Stg|Stiege|Stock|St|Top|Tür|Tuer|Whg|Wohnung|OG|EG|Etage|Block)\.?[ \t]*${D}{1,3}[a-zA-Z]?(?:\/${D}{1,3})*)`;
const NUMBER_AND_UNITS = `${HOUSE_NUMBER}${UNIT}{0,3}`;
/** "Postfach 1234" (up to eight digits, DE boxes are longer than AT ones). */
const PO_BOX = String.raw`(?:Postfach|PF)[ \t]+${D}{1,8}`;
/** "c/o Maria Muster" or "z. H. ..." in a line of its own, in front of the street. */
const CARE_OF = String.raw`(?:(?:[cC]\/[oO]|z\.[ \t]?H\.|p\.[ \t]?A\.)[ \t]+\p{L}[\p{L}.' \-]*\n[ \t]*)`;
/** What follows a postcode but is no place: "2026 Euro", "1500 Uhr", "2026 Januar". */
export const NOT_A_PLACE = `(?!(?:Euro|EUR|Uhr|Stück|Prozent|Jänner|Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)${WORD_END})`;
/** AT 4-digit (1000-9999) or DE 5-digit postcode, optionally with the country prefix ("A-1030"). */
export const POSTCODE = String.raw`(?:(?:A|D|CH|AT|DE)-)?(?:[1-9]${D}{3}|${D}{5})`;
const CITY_LINE = String.raw`${POSTCODE}[ \t]+${NOT_A_PLACE}\p{Lu}[\p{L}.' \-]*\p{L}`;

const LEGACY = new RegExp(
  String.raw`${LINE_START}(?<address>\p{Lu}[\p{L}.' \-]*?[ \t]${D}{1,4}[a-zA-Z]?(?:\/${D}{1,4}[a-zA-Z]?)*[ \t]*\n(?:[ \t]*\n){0,2}(?:(?:A|D|CH)-)?(?:[1-9]${D}{3}|${D}{5})[ \t]+\p{Lu}[\p{L}.' \-]*\p{L})[ \t]*${LINE_END}`,
  'dgu',
);

const MULTI_LINE = new RegExp(
  String.raw`${LINE_START}(?<address>${CARE_OF}?(?:\p{Lu}[\p{L}.' \-]*?[ \t]${NUMBER_AND_UNITS}|${PO_BOX})[ \t]*\n(?:[ \t]*\n){0,2}${CITY_LINE})[ \t]*${LINE_END}`,
  'dgu',
);

const STREET_WORD = String.raw`\p{Lu}[\p{L}'\-]*(?:[Ss]tra(?:ß|ss)e|[Ss]tr\.|[Ww]eg|[Aa]llee|[Pp]latz|[Rr]ing|[Dd]amm|[Gg]asse|[Gg]ürtel|[Zz]eile|[Uu]fer|[Ss]teig)`;
/** Where a street may start inside a line: after a comma, colon or semicolon, or after a word that introduces an address. */
const EMBEDDED = String.raw`(?<=(?:[,:;(]|${WORD_START}(?:in|an|am|von|nach|bei|Anschrift|Adresse|wohnhaft))[ \t]{1,3})`;
const SINGLE_LINE = new RegExp(
  String.raw`${EMBEDDED}(?<address>${STREET_WORD}[ \t]+${NUMBER_AND_UNITS}(?:[ \t]*,[ \t]*|[ \t]+)${POSTCODE}[ \t]+${NOT_A_PLACE}\p{Lu}[\p{L}'\-]*(?:[ \t]+(?:am|an|im|bei|ob)[ \t]+\p{Lu}[\p{L}'\-]*)?)`,
  'dgu',
);

/**
 * Postal address as found in the recipient block, DE and AT:
 *
 * - "Street 12[a|-14|/3|, Stg. 2/Top 5]" or "Postfach 1234", optionally after a "c/o ..." line,
 *   followed by "AT 4-digit or DE 5-digit postcode + city" (also "A-1030 Wien", "Wien-Landstraße"),
 *   with up to two blank lines in between (OCR output).
 * - In running text, after a comma, colon or an introducing word ("wohnhaft in"): "Rosenweg 12,
 *   12345 Beispielstadt" (or without the comma) on one line, but only with a street word ending in -straße, -weg, -allee,
 *   -platz, -ring, -damm, -gasse, ... A postcode followed by an amount, time or month is no address.
 *
 * Single-line addresses at the start of a line ("Hauptplatz 1, 6999 Musterstadt") are typically the
 * sender's letterhead and are kept, as are all addresses in the letterhead of an authority
 * (authority-context.ts): there the result is exactly that of the two-line form without the
 * extensions. Street names without house number are left to NER.
 */
export class PostalAddressDetector implements Detector {
  readonly name = 'postal_address';

  detect(text: string): Entity[] {
    const found = [...matchAll(MULTI_LINE, text, 'address'), ...matchAll(SINGLE_LINE, text, 'address')];
    if (found.length === 0) {
      return [];
    }
    // Authority letterhead: unchanged behaviour (the extensions do not apply there).
    const inHead = (offset: number): boolean => isInLetterhead(text, offset);
    const matches = [
      ...found.filter((m) => !inHead(m.offset)),
      ...matchAll(LEGACY, text, 'address').filter((m) => inHead(m.offset)),
    ].sort((a, b) => a.offset - b.offset);

    const result: Entity[] = [];
    let end = -1;
    for (const { value, offset } of matches) {
      if (offset < end) {
        continue; // overlapping match: the first one wins
      }
      end = offset + value.length;
      result.push(
        createEntity({ type: EntityType.Address, value, offset, confidence: 0.8, detector: 'postal_address' }),
      );
    }

    return result;
  }
}

/** A place after the postcode on the same line: one word, optionally "am/an/im/bei/ob <Word>" ("Neudorf am See"). */
const PLACE = String.raw`(?:(?:Bad|Sankt|St\.)[ \t]+)?\p{Lu}[\p{L}'\-]*(?:[ \t]+(?:am|an|im|bei|ob)[ \t]+\p{Lu}[\p{L}'\-]*)?`;
/** Postcode and place right after an address span: same line (comma optional) or the next line. */
const POSTCODE_AND_PLACE = new RegExp(
  String.raw`(?:[ \t]*,[ \t]*|[ \t]+|[ \t]*\n(?:[ \t]*\n){0,2}[ \t]*)${POSTCODE}[ \t]+${NOT_A_PLACE}${PLACE}`,
  'uy',
);

/**
 * An address span that ends right before a postcode and place ("Musterweg 12" + " 1234 Beispielort", from NER or a
 * known value) would leave the place of residence readable: the span takes them in. Spans that already end with
 * the place are not changed, nor is anything that is no address.
 */
export function completeAddresses(text: string, entities: readonly Entity[]): Entity[] {
  return entities.map((entity) => {
    if (entity.type !== EntityType.Address) {
      return entity;
    }
    POSTCODE_AND_PLACE.lastIndex = entity.offset + entity.value.length;
    const tail = POSTCODE_AND_PLACE.exec(text);

    return tail === null ? entity : { ...entity, value: entity.value + tail[0] };
  });
}
