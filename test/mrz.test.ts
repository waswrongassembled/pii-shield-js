import { describe, expect, it } from 'vitest';

import { checkResidual, defaultDetectors, EntityExtractor, EntityType, MrzDetector, PiiShield } from '../src/index.js';
import { mrzCheckDigit } from '../src/validators/mrz-check-digit.js';

const found = (text: string): [string, string][] => new MrzDetector().detect(text).map((e) => [e.type, e.value]);

/** Pads a line with fillers to the length of its format. */
const pad = (line: string, length: number): string => line.padEnd(length, '<');
const withCheck = (field: string): string => `${field}${String(mrzCheckDigit(field))}`;

// Specimen data of ICAO Doc 9303 (the fictitious state "Utopia") and invented German-style lines.
const TD3: readonly [string, string] = [
  'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<',
  'L898902C36UTO7408122F1204159ZE184226B<<<<<10',
];
const TD1 = ['I<UTOD231458907<<<<<<<<<<<<<<<', '7408122F1204159UTO<<<<<<<<<<<6', 'ERIKSSON<<ANNA<MARIA<<<<<<<<<<'];
const DE_TD1 = [
  pad(`IDD<<${withCheck('L4T7X2K90')}`, 30),
  pad(`${withCheck('800101')}<${withCheck('310630')}D`, 29) + '4',
  pad('MUSTERMANN<<ERIKA', 30),
];

describe('mrzCheckDigit', () => {
  it.each([
    ['L898902C3', 6],
    ['740812', 2],
    ['120415', 9],
    ['D23145890', 7],
    ['<<<', 0],
  ])('%s → %i', (field, digit) => {
    expect(mrzCheckDigit(field)).toBe(digit);
  });
});

describe('MrzDetector', () => {
  it('reads a passport zone (two lines of 44)', () => {
    expect(found(TD3.join('\n'))).toEqual([
      [EntityType.Person, 'ERIKSSON<<ANNA<MARIA'],
      [EntityType.IdDocument, 'L898902C36'],
      [EntityType.BirthDate, '7408122'],
    ]);
  });

  it('reads an identity card zone (three lines of 30)', () => {
    expect(found(TD1.join('\n'))).toEqual([
      [EntityType.IdDocument, 'D231458907'],
      [EntityType.BirthDate, '7408122'],
      [EntityType.Person, 'ERIKSSON<<ANNA<MARIA'],
    ]);
  });

  it('reads a German identity card zone', () => {
    expect(found(DE_TD1.join('\n'))).toEqual([
      [EntityType.IdDocument, 'L4T7X2K905'],
      [EntityType.BirthDate, withCheck('800101')],
      [EntityType.Person, 'MUSTERMANN<<ERIKA'],
    ]);
  });

  it('keeps the positions when OCR joins the lines into running text', () => {
    const text = `Unterschrift der Inhaberin  ${DE_TD1.join(' ')}  Seite 2`;
    for (const entity of new MrzDetector().detect(text)) {
      expect(text.slice(entity.offset, entity.offset + entity.value.length)).toBe(entity.value);
    }
    expect(found(text).map(([type]) => type)).toEqual([EntityType.IdDocument, EntityType.BirthDate, EntityType.Person]);
  });

  it('masks a number with a misread check digit, with lower confidence', () => {
    const line = TD3[1].replace('L898902C36', 'L898902C35');
    const number = new MrzDetector().detect(`${TD3[0]}\n${line}`).find((e) => e.type === EntityType.IdDocument);
    expect(number?.value).toBe('L898902C35');
    expect(number?.confidence).toBeLessThan(1);
  });

  it('masks a passport number with an extra OCR character and a space inside the line', () => {
    const line2 = `K${withCheck('C01X00T47')}D<<64081 2${String(mrzCheckDigit('640812'))}F${withCheck('270228')}`;
    const text = `${pad('P<D<<MUSTERMANN<<ERIKA', 44)}\n${pad(line2, 44)}`;
    const entities = new MrzDetector().detect(text);
    const number = entities.find((e) => e.type === EntityType.IdDocument);
    expect(number?.value).toContain('KC01X00T47');
    expect(entities.map((e) => e.type)).toContain(EntityType.BirthDate);
    expect(entities.map((e) => e.type)).toContain(EntityType.Person);
  });

  it('masks an identity card number with an extra OCR character and a garbled date line', () => {
    const text = [
      pad('IDD<<L4T7X2K90K5', 30),
      pad(`${withCheck('800101')}<3A06305D`, 29) + '4',
      pad('MUSTERMANN<<ERIKA', 30),
    ].join('\n');
    const entities = new MrzDetector().detect(text);
    expect(entities.find((e) => e.type === EntityType.IdDocument)?.value).toBe('L4T7X2K90K5');
    expect(entities.find((e) => e.type === EntityType.BirthDate)?.value).toBe(withCheck('800101'));
    expect(entities.find((e) => e.type === EntityType.Person)?.value).toBe('MUSTERMANN<<ERIKA');
  });

  it.each([
    'std::cout << value << std::endl;',
    'Die Werte a << b und c >> d sind gleich.',
    '<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<',
    'REISEPASS PASSPORT PASSEPORT BUNDESREPUBLIK DEUTSCHLAND',
    'Rechnung 2026-0042 vom 12.08.2026, Kundennummer 74081224',
    'ABCDEFGH<<IJKLMNOP<<QRSTUVWX<<YZ', // no document structure, too few digits for a zone
  ])('finds nothing in %j', (text) => {
    expect(found(text).filter(([type]) => type !== EntityType.Person)).toEqual([]);
  });

  it('finds no name outside a zone with a number or birth date', () => {
    expect(found('ABCDEFGH<<IJKLMNOP<<QRSTUVWX<<YZ')).toEqual([]);
  });

  it('is part of the default detectors and masks the whole zone', () => {
    expect(defaultDetectors().some((d) => d instanceof MrzDetector)).toBe(true);
    const types = new EntityExtractor().extract(TD3.join('\n')).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining([EntityType.IdDocument, EntityType.BirthDate, EntityType.Person]));
    const text = new PiiShield().redact(TD1.join('\n')).redactedText;
    expect(text).not.toContain('D23145890');
    expect(text).not.toContain('740812');
    expect(text).not.toContain('ERIKSSON');
  });

  it.each([
    ['passport', TD3.join('\n')],
    ['identity card', TD1.join('\n')],
    ['German identity card in running text', `Unterschrift ${DE_TD1.join(' ')} Seite 2`],
  ])('leaves no residual finding after redacting a %s zone', (_, text) => {
    const { redactedText } = new PiiShield().redact(text);
    expect(checkResidual(redactedText).findings).toEqual([]);
  });
});
