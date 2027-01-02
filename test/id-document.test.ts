import { describe, expect, it } from 'vitest';

import { EntityExtractor, EntityType, IdDocumentDetector, PiiShield } from '../src/index.js';
import { isValidDeDocumentNumber } from '../src/validators/de-document-number.js';

const found = (text: string): string[] => new IdDocumentDetector().detect(text).map((e) => e.value);

// All numbers are invented. DE numbers carry a check digit computed with the 7-3-1 weights.
describe('isValidDeDocumentNumber', () => {
  it.each(['L4T7X2K905', 'C8FG31M054'])('accepts %s', (value) => {
    expect(isValidDeDocumentNumber(value)).toBe(true);
  });

  it.each([
    'L4T7X2K903', // wrong check digit
    'L4T7X2K90', // no check digit
    'A4T7X2K902', // A is not used in these numbers
    'l4t7x2k902',
    '',
  ])('rejects %j', (value) => {
    expect(isValidDeDocumentNumber(value)).toBe(false);
  });
});

describe('IdDocumentDetector', () => {
  it.each([
    ['Personalausweis: L4T7X2K90', 'L4T7X2K90'],
    ['Personalausweisnummer L4T7X2K905', 'L4T7X2K905'],
    ['Personalausweis-Nr.: L4T7X2K90 5', 'L4T7X2K90 5'],
    ['Ausweis Nr. 41839275', '41839275'],
    ['Ausweisnummer:\nT7KM49Z21', 'T7KM49Z21'],
    ['Reisepass Nr. C8FG31M05', 'C8FG31M05'],
    ['Reisepassnummer: P4417093', 'P4417093'],
    ['Ihr Reisepass U 5520817 ist abgelaufen.', 'U 5520817'],
    ['Passnummer C8FG31M054', 'C8FG31M054'],
    ['Pass-Nr. P4417093', 'P4417093'],
    ['Führerschein Nr. 20481593', '20481593'],
    ['Führerscheinnummer: K3178PQ4T62', 'K3178PQ4T62'],
    ['FÜHRERSCHEIN-NR 20481593', '20481593'],
    ['Lenkberechtigung Nr. 20481593', '20481593'],
    ['Identitätsausweis lautet 41839275', '41839275'],
  ])('finds the number in %j', (text, value) => {
    const entities = new IdDocumentDetector().detect(text);

    expect(entities.map((e) => e.value)).toEqual([value]);
    expect(entities[0]).toMatchObject({ type: EntityType.IdDocument, detector: 'id_document' });
    const offset = entities[0]?.offset ?? -1;
    expect(text.slice(offset, offset + value.length)).toBe(value);
  });

  it('is certain when the check digit matches', () => {
    const [plain] = new IdDocumentDetector().detect('Reisepass C8FG31M05');
    const [checked] = new IdDocumentDetector().detect('Reisepass C8FG31M054');

    expect([plain?.confidence, checked?.confidence]).toEqual([0.9, 1]);
  });

  it('keeps a number whose check digit does not match (a misread digit must not leak it)', () => {
    expect(found('Reisepass C8FG31M055')).toEqual(['C8FG31M055']);
  });

  it('takes a following digit only if it is the check digit', () => {
    expect(found('Ausweis L4T7X2K90 7 Seiten')).toEqual(['L4T7X2K90']);
  });

  it.each([
    ['Dokumentenart: Personalausweis   Dokumentennummer: L4T7X2K90   Ausstellungsdatum', 'L4T7X2K90'],
    ['Art: Reisepass\nReisedokument Art des / Nummer: C8FG31M05\nReisedokument', 'C8FG31M05'],
    ['Typ/Type/Type Code/Code Pass-Nr./Passport No./Passeport N°\nP D XYZ C8FG31M05 12', 'C8FG31M05'],
    ['Reisepass K7MNPRTXZ 01.02.2030', 'K7MNPRTXZ'], // a single digit
    ['Reisedokument\nNummer: C8FG31M05 4 gültig', 'C8FG31M05 4'], // separate check digit
    ['Typ/Type/Type Code/Code Pass-Nr./Passport No./Passeport N°\nP D C8FG31MO5 12', 'C8FG31MO5'], // OCR read 0 as O
    ['Reisepass Nr. P D L4T7X2KO0', 'L4T7X2KO0'], // O for 0, code letters in between
    ['Typ/Type Kode/Code Pass-Nr./Passport No./Passeport N°\nP D C8FA31MXZ 9. Name', 'C8FA31MXZ'], // data page row, misread letter
    ['Passport No. P UTO L898902C3', 'L898902C3'], // data page row, other state
  ])('finds a number in the German form near a document word in %j', (text, value) => {
    const entities = new IdDocumentDetector().detect(text);

    expect(entities.map((e) => e.value)).toEqual([value]);
    const offset = entities[0]?.offset ?? -1;
    expect(text.slice(offset, offset + value.length)).toBe(value);
  });

  it('does not count a document number twice', () => {
    expect(found('Reisepass Nr. C8FG31M05')).toEqual(['C8FG31M05']);
  });

  it.each([
    'Rechnung C8FG31M05', // German form, no document word
    'Reisepass beantragt. Kundennummer KFGHJLMNP', // no digit
    'Ausweis vorlegen, Vorgang C8FG31M05/2026', // part of a reference
    'Parkausweis C8FG31M05',
    `Reisepass ${'x'.repeat(90)} C8FG31M05`, // too far away
    'Personalausweis c8fg31m05', // lower case
    'Reisepass beantragt, Vorgang KOFFERRAUM', // letters only
    'Reisepass: ROTORBLATT', // letters only
    'Reisepass P D ROTORBLATT', // data page row without a digit
  ])('finds no near number in %j', (text) => {
    expect(found(text)).toEqual([]);
  });

  it.each([
    'L4T7X2K905', // no context word
    'Rechnung 41839275',
    'Parkausweis 41839275',
    'Pass 20481593',
    'Führerschein seit 1998',
    'Personalausweis gültig bis 01.02.2031',
    'Reisepass beantragen',
    'Führerschein Klasse B',
    'Ausweis Nr. 123', // too short
  ])('finds nothing in %j', (text) => {
    expect(found(text)).toEqual([]);
  });

  it('is part of the default detectors and gets its own placeholder', () => {
    const result = new PiiShield().redact('Führerschein Nr. 01234567, Reisepass P4417093.');

    expect(result.redactedText).toBe('Führerschein Nr. ⟦ID_DOCUMENT_1⟧, Reisepass ⟦ID_DOCUMENT_2⟧.');
    expect(new PiiShield().restore(result.redactedText, result).text).toContain('01234567');
  });

  it('wins over the phone detector for a number with a leading zero', () => {
    expect(new EntityExtractor().extract('Führerschein Nr. 01234567').map((e) => e.type)).toEqual(['ID_DOCUMENT']);
  });
});
