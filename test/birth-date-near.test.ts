import { describe, expect, it } from 'vitest';

import {
  BirthDateDetector,
  checkResidual,
  PiiShield,
  BirthDateNearDetector,
  defaultDetectors,
  EntityExtractor,
  EntityType,
} from '../src/index.js';

const found = (text: string): string[] => new BirthDateNearDetector().detect(text).map((e) => e.value);

// All dates are invented.
describe('BirthDateNearDetector', () => {
  it.each([
    ['Geburtstag/Date of birth/Date de naissance (4)  Geburtsort (5)  Linz  12.08.1974', '12.08.1974'],
    ['Date of birth: 03.11.1985', '03.11.1985'],
    ['Geburtsdatum / Date of birth\nStaatsangehörigkeit DEUTSCH\n01.02.1990', '01.02.1990'],
    ['Date de naissance 7.4.1962', '7.4.1962'],
    ['Data di nascita 21 06 1979', '21 06 1979'],
    ['Geburtstag: 12. 08. 1974', '12. 08. 1974'],
    ['DOB 30.09.2001', '30.09.2001'],
    ['Geburtsdatum 12 . 08 .1974 Geburtsort', '12 . 08 .1974'], // OCR spaces around the dots
    [
      `Name          Vorname       Geburtsdatum   Geburtsort     Staatsangehörigkeit   Dokument\n${'-'.repeat(80)}\nMuster        Erika         12.08.1974     Linz           deutsch`,
      '12.08.1974',
    ], // table: label in the header row
  ])('finds the birth date in %j', (text, value) => {
    const entities = new BirthDateNearDetector().detect(text);
    expect(entities.map((e) => e.value)).toEqual([value]);
    const offset = entities[0]?.offset ?? -1;
    expect(text.slice(offset, offset + value.length)).toBe(value);
  });

  it('takes only the first date after the word', () => {
    expect(found('Date of birth 12.08.1974  Date of issue 01.03.2020  Date of expiry 01.03.2030')).toEqual([
      '12.08.1974',
    ]);
  });

  it.each([
    'Rechnung vom 12.08.2026, fällig am 01.09.2026', // no birth word
    `Date of birth ${'x'.repeat(210)} 12.08.1974`, // too far away
    'Geburtsdatum: 31.02.1992', // impossible date
    'Geburtstag der Firma: 12.08.1874', // before 1900
    'Date of birth: __.__.____',
    'Geburtstagsfeier am 12.08.2026 um 18 Uhr', // part of another word
    `Bitte nennen Sie uns Ihr Geburtsdatum. ${'x'.repeat(90)} Frist: 15.03.${String(new Date().getFullYear())}`, // far, this year
  ])('finds nothing in %j', (text) => {
    expect(found(text)).toEqual([]);
  });

  it('does not find a date the PHP-compatible detector already finds twice', () => {
    const text = 'Geburtsdatum: 01.01.1970';
    expect(new BirthDateDetector().detect(text).map((e) => e.value)).toEqual(['01.01.1970']);
    const dates = new EntityExtractor().extract(text).filter((e) => e.type === EntityType.BirthDate);
    expect(dates.map((e) => e.value)).toEqual(['01.01.1970']);
  });

  it('is part of the default detectors', () => {
    expect(defaultDetectors().some((d) => d instanceof BirthDateNearDetector)).toBe(true);
  });

  it('does not take the next date when the birth date is already a placeholder', () => {
    expect(found('Geburtsdatum ⟦BIRTH_DATE_1⟧  Ausstellungsdatum 01.03.2020')).toEqual([]);
    expect(found('Geburtsdatum ¦¦¦¦¦¦¦¦¦¦  Ausstellungsdatum 01.03.2020')).toEqual([]);
  });

  it('leaves no residual finding after a redaction', () => {
    const text = 'Geburtstag/Date of birth (4)  12.08.1974  Ausstellungsdatum/Date of issue 01.03.2020';
    const { redactedText } = new PiiShield().redact(text);
    expect(redactedText).not.toContain('12.08.1974');
    expect(checkResidual(redactedText).clean).toBe(true);
  });
});
