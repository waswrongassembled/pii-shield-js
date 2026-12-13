import { describe, expect, it } from 'vitest';

import { createEntity, type Entity, EntityType, PiiShield } from '../src/index.js';

// Every name here is invented.
/** Reports each given piece of the text as the NER detector would. */
const ner =
  (...pieces: string[]) =>
  (text: string): Entity[] =>
    pieces.map((value) =>
      createEntity({ type: EntityType.Person, value, offset: text.indexOf(value), detector: 'ner' }),
    );

const redactNer = (text: string, ...pieces: string[]) =>
  new PiiShield({ detectors: [ner(...pieces)] }).redact(text).redactedText;

describe('labels and role words are not personal data', () => {
  it.each([
    'Name',
    'Vorname',
    'Anschrift:',
    'Empfänger',
    'Empfänger/in',
    'PLZ / Ort',
    'Straße, Hausnummer',
    'Versicherungsnehmerin',
    'Name und Anschrift des Antragstellers',
    'E-Mail',
    '________',
    '.....',
  ])('a finding %j from NER gives no placeholder', (piece) => {
    const text = `Formular\n${piece}\nEnde`;

    expect(redactNer(text, piece)).toBe(text);
  });

  it.each([
    ['Name: Erika Beispiel', 'Name: ⟦PERSON_1⟧'],
    ['Empfängerin: Erika Beispiel', 'Empfängerin: ⟦PERSON_1⟧'],
    ['Erika Beispiel\nAnschrift', '⟦PERSON_1⟧\nAnschrift'],
  ])('a label around a name stays readable: %j', (text, expected) => {
    expect(redactNer(text, text)).toBe(expected);
  });

  it.each(['Erika Beispiel', 'Ortner', 'Namik Beispiel', 'Anna Land', 'Richter', 'Bauer'])('keeps %j', (name) => {
    expect(redactNer(`an ${name},`, name)).toBe('an ⟦PERSON_1⟧,');
  });

  it.each([
    'Herr/Frau Name Vorname\nZahlungsempfänger',
    'Sehr geehrte Frau Kundin,',
    'Herr Antragsteller wohnt hier.',
    'Frau\nName Vorname',
    'Name: ________\nVorname: ________\nAnschrift: ________\nGeburtsdatum: __.__.____',
  ])('an empty form gives no placeholder: %j', (text) => {
    expect(new PiiShield().redact(text).redactedText).toBe(text);
  });

  it('never drops a known value', () => {
    const shield = new PiiShield({ knownValues: [{ value: 'Kundin', type: EntityType.Person }] });

    expect(shield.redact('Frau Kundin').redactedText).toBe('Frau ⟦PERSON_1⟧');
  });

  it('a dropped label does not hide an overlapping rule finding', () => {
    const text = 'E-Mail erika@example.com';
    const shield = new PiiShield({
      detectors: [
        ner('E-Mail'),
        (t) => [createEntity({ type: 'EMAIL', value: 'erika@example.com', offset: t.indexOf('erika') })],
      ],
    });

    expect(shield.redact(text).redactedText).toBe('E-Mail ⟦EMAIL_1⟧');
  });
});
