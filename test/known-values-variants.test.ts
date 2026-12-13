import { describe, expect, it } from 'vitest';

import { EntityType, type KnownValue, PiiShield } from '../src/index.js';

// Every value here is invented.
const redact = (value: string, text: string, type: KnownValue['type'] = EntityType.Person) =>
  new PiiShield({ detectors: [], knownValues: [{ value, type }] }).redact(text).redactedText;

describe('known values: variants of punctuation, hyphens, spaces and case', () => {
  it.each([
    ['Dr. Erika Beispiel', 'an Dr Erika Beispiel,'],
    ['Dr Erika Beispiel', 'an Dr. Erika Beispiel,'],
    ['Erika Müller-Beispiel', 'an Erika Mueller Beispiel,'],
    ['Erika Müller Beispiel', 'an Erika Müller-Beispiel,'],
    ['Erika Müller-Beispiel', 'an Erika Müller – Beispiel,'],
    ['Erika Müller-Beispiel', 'an ERIKA MÜLLERBEISPIEL,'],
    ['Muster Handel GmbH & Co. KG', 'an muster handel gmbh & co KG,'],
    ['Erika Beispiel', 'an Erika  \n Beispiel,'],
    ['Erika Beispiel', 'an Erika.Beispiel,'],
    ['Erika Beispiel', 'an Erika Bei-\nspiel,'],
  ])('%j matches in %j', (value, text) => {
    const found = redact(value, text);

    expect(found).toBe('an ⟦PERSON_1⟧,');
  });

  it.each([
    ['Musterweg 3, 1010 Wien', 'an Musterweg 3 1010 Wien,'],
    ['Musterstr. 3', 'an Musterstr.3,'],
  ])('%j matches in %j', (value, text) => {
    expect(redact(value, text, EntityType.Address)).toBe('an ⟦ADDRESS_1⟧,');
  });

  it.each([
    ['AT61 1904 3002 3457 3201', 'an AT611904300234573201,'],
    ['AT611904300234573201', 'an AT61 1904 3002 3457 3201,'],
    ['0664 1234567', 'an 0664/123 45 67,'],
    ['0664/1234567', 'an 0664-1234567,'],
    ['KD-4417093', 'an KD 441 70 93,'],
  ])('identifier %j matches in %j', (value, text) => {
    expect(redact(value, text, EntityType.Other)).toBe('an ⟦OTHER_1⟧,');
  });

  it('keeps punctuation that belongs to the value', () => {
    expect(redact('Muster GmbH.', 'an die Muster GmbH.')).toBe('an die ⟦PERSON_1⟧');
    expect(redact('(Beispiel)', 'x (Beispiel) y')).toBe('x ⟦PERSON_1⟧ y');
  });

  it.each([
    ['Erika Beispiel', 'Erika und Beispiel'],
    ['Erika Beispiel', 'ErikaBeispielhaft'],
    ['Erika Beispiel', 'Erika ------ Beispiel'],
    ['Ali', 'A.li, Al-i, A li'],
    ['4417093', '44170931 und 1 4417093x'],
    ['AT61 1904', 'AT61 19045'],
  ])('%j does not match %j', (value, text) => {
    expect(redact(value, text)).toBe(text);
  });

  it('stays fast on long runs of spaces and punctuation', () => {
    const text = `Erika${' '.repeat(50_000)}x Erika${'. '.repeat(25_000)}Beispie`;
    const started = performance.now();
    redact('Erika Beispiel', text);
    redact('AT61 1904 3002', `AT61${' '.repeat(100_000)}x`);

    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('known values with other characters between their parts', () => {
  it.each([
    ['erika.beispiel@example.com', 'an erika.beispiel@example.com,'],
    ['Erika+Beispiel@example.com', 'an erika+beispiel@example.com,'],
    ['Beispiel #4417', 'an Beispiel #4417,'],
    ['Muster+Sohn', 'an MUSTER+SOHN,'],
    ['=Muster=', 'an =Muster=,'],
    ['KD_4417093', 'an KD_4417093,'],
    ['(0664) 1234567', 'an (0664) 1234567,'],
    ['4417093#2026', 'an 4417093#2026,'],
    ['4417093,50', 'an 4417093,50,'],
  ])('%j is found where it is written like that', (value, text) => {
    expect(redact(value, text, EntityType.Other)).toBe('an ⟦OTHER_1⟧,');
  });

  it('does not treat such a character as a space', () => {
    expect(redact('erika@example.com', 'erika example com', EntityType.Email)).toBe('erika example com');
  });
});
