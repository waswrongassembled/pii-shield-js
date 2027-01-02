import type { Detector } from '../detector.js';
import { createEntity, type Entity } from '../entity.js';
import { EntityType } from '../entity-type.js';
import { mrzCheckDigit } from '../validators/mrz-check-digit.js';

/** Characters of a machine-readable zone. */
const TOKEN = /[A-Z0-9<]+/g;
/** Shortest zone worth reading: one line of an identity card (TD1) has 30 characters. */
const MIN_ZONE = 30;

/** Birth date, its check digit, sex, expiry date and its check digit (TD1 line 2, TD2/TD3 line 2). */
const DATES = /(?<birth>[0-9]{6})(?<birthCheck>[0-9])[MFX<](?<expiry>[0-9]{6})(?<expiryCheck>[0-9])/g;
/** Document code, issuing state and document number with check digit (TD1 line 1). */
const TD1_NUMBER = /[IAC][A-Z<][A-Z<]{3}(?<number>[A-Z0-9][A-Z0-9<]{8})(?<check>[0-9<])/g;
/** TD1 line 1 when OCR added or misread a character: the run after document code and state. */
const TD1_RUN = /[IAC][A-Z<][A-Z<]{3}(?<run>[A-Z0-9]{9,12})(?=<)/g;
/** Letters and digits between fillers. */
const SEGMENT = /[A-Z0-9]+/g;
/** Surname, `<<`, given names (TD1 line 3, TD2/TD3 line 1 after document code and issuing state). */
const NAME = /[A-Z]{2,}(?:<[A-Z]+)*<<[A-Z]{2,}(?:<[A-Z]+)*(?![A-Z0-9])/g;
/** Document code and issuing state in front of a name (TD2/TD3 line 1). */
const NAME_PREFIX = /[PIVAC][A-Z<]$/;

interface Zone {
  /** The zone without the white space OCR put between (or inside) its lines. */
  readonly compact: string;
  /** Offset in the text of every character of `compact`. */
  readonly offsets: readonly number[];
}

/**
 * Machine-readable zones of passports and identity cards (ICAO Doc 9303, TD1/TD2/TD3): document number
 * (`ID_DOCUMENT`), birth date (`BIRTH_DATE`, with its check digit) and name (`PERSON`).
 *
 * A zone is a run of upper-case tokens with fillers (`<`), at least 30 characters long, with `<<` in it;
 * OCR often joins its lines or splits them with spaces, so white space between the tokens is ignored.
 * Fields are found by their structure and check digits. A number whose check digit does not match is
 * still masked (a misread digit must not leak it), with lower confidence. A name only counts in a zone
 * where a document number or birth date was found.
 */
export class MrzDetector implements Detector {
  readonly name = 'mrz';

  detect(text: string): Entity[] {
    const entities: Entity[] = [];
    for (const zone of zones(text)) {
      entities.push(...readZone(text, zone));
    }

    return entities.sort((a, b) => a.offset - b.offset);
  }
}

function zones(text: string): Zone[] {
  const result: Zone[] = [];
  let run: { token: string; index: number }[] = [];
  const flush = (): void => {
    // Header words ("PASSPORT") carry neither fillers nor digits: not part of the zone.
    const inZone = (t: string): boolean => t.includes('<') || /[0-9]/.test(t);
    let from = 0;
    let to = run.length;
    while (from < to && !inZone(run[from]?.token ?? '')) from++;
    while (to > from && !inZone(run[to - 1]?.token ?? '')) to--;
    let compact = '';
    const offsets: number[] = [];
    for (const { token, index } of run.slice(from, to)) {
      compact += token;
      for (let i = 0; i < token.length; i++) offsets.push(index + i);
    }
    if (compact.length >= MIN_ZONE && compact.includes('<<')) {
      result.push({ compact, offsets });
    }
    run = [];
  };
  let end = -1;
  for (const match of text.matchAll(TOKEN)) {
    // OCR joins the lines of a zone or splits them with spaces: tokens separated only by white space belong together.
    if (end < 0 || !/^\s+$/.test(text.slice(end, match.index))) {
      flush();
    }
    run.push({ token: match[0], index: match.index });
    end = match.index + match[0].length;
  }
  flush();

  return result;
}

function readZone(text: string, zone: Zone): Entity[] {
  const { compact } = zone;
  const found: Entity[] = [];
  const add = (type: EntityType, start: number, length: number, confidence: number): void => {
    const from = zone.offsets[start];
    const to = zone.offsets[start + length - 1];
    if (from === undefined || to === undefined) {
      return;
    }
    if (found.some((e) => e.offset <= to && from < e.offset + e.value.length)) {
      return;
    }
    found.push(createEntity({ type, value: text.slice(from, to + 1), offset: from, confidence, detector: 'mrz' }));
  };

  const consumed: [number, number][] = [];
  for (const match of compact.matchAll(DATES)) {
    const { birth = '', birthCheck, expiry = '', expiryCheck } = match.groups ?? {};
    const birthValid = mrzCheckDigit(birth) === Number(birthCheck);
    if (!isDate(birth) || !(birthValid || mrzCheckDigit(expiry) === Number(expiryCheck))) {
      continue;
    }
    add(EntityType.BirthDate, match.index, 7, birthValid ? 1 : 0.8);
    consumed.push([match.index, match.index + match[0].length]);
    // TD2/TD3: number, check digit and nationality stand right before the birth date.
    const before = compact.slice(match.index - 13, match.index);
    if (match.index >= 13 && /^[A-Z0-9][A-Z0-9<]{8}[0-9][A-Z<]{3}$/.test(before) && /[0-9]/.test(before.slice(0, 9))) {
      // OCR may have added characters in front of the number, and the state may be followed by fillers.
      let start = match.index - 13;
      while (start > 0 && /[A-Z0-9]/.test(compact.charAt(start - 1))) start--;
      const state = /^[A-Z]{1,3}(?=<)/.exec(before.slice(10))?.[0].length ?? 0;
      add(EntityType.IdDocument, start, match.index - 3 - start + state, checked(before.slice(0, 9), before.charAt(9)));
    }
  }
  for (const match of compact.matchAll(TD1_NUMBER)) {
    const { number = '', check = '' } = match.groups ?? {};
    if (number.replace(/[^0-9]/g, '').length < 2) {
      continue;
    }
    add(EntityType.IdDocument, match.index + 5, 10, checked(number, check));
  }
  for (const match of compact.matchAll(TD1_RUN)) {
    const { run = '' } = match.groups ?? {};
    if (run.replace(/[^0-9]/g, '').length >= 2) {
      add(EntityType.IdDocument, match.index + 5, run.length, 0.7);
    }
  }
  // Fail closed: in a zone with the digits of birth and expiry date, a field that the structure did not
  // explain (misread by OCR) is masked too. Seven digits forming a date are a birth date.
  if ((compact.match(/[0-9]/g)?.length ?? 0) >= 12) {
    for (const segment of compact.matchAll(SEGMENT)) {
      const start = segment.index;
      const stop = start + segment[0].length;
      if (consumed.some(([a, b]) => a < stop && start < b) || (segment[0].match(/[0-9]/g)?.length ?? 0) < 4) {
        continue;
      }
      const birth = /^[0-9]{7}$/.test(segment[0]) && isDate(segment[0].slice(0, 6));
      add(birth ? EntityType.BirthDate : EntityType.IdDocument, start, segment[0].length, 0.6);
    }
  }
  if (found.length === 0) {
    return [];
  }
  for (const match of compact.matchAll(NAME)) {
    const prefixed = NAME_PREFIX.test(compact.slice(Math.max(0, match.index - 2), match.index));
    const skip = prefixed && match[0].length > 3 && match[0].indexOf('<') > 3 ? 3 : 0;
    add(EntityType.Person, match.index + skip, match[0].length - skip, 0.9);
  }

  return found;
}

function checked(number: string, check: string): number {
  return mrzCheckDigit(number) === Number(check) ? 1 : 0.8;
}

/** YYMMDD with a possible month and day. */
function isDate(value: string): boolean {
  const month = Number(value.slice(2, 4));
  const day = Number(value.slice(4, 6));

  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}
