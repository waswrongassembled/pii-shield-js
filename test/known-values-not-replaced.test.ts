import { describe, expect, it } from 'vitest';

import { createEntity, type Entity, EntityType, type KnownValue, PiiShield } from '../src/index.js';

// Every name here is invented.
const person: KnownValue = { value: 'Erika Beispiel', type: EntityType.Person };

/** A detector that reports the given piece of the text, as a NER service would. */
const span =
  (piece: string, type: EntityType = EntityType.Address) =>
  (text: string): Entity[] => [createEntity({ type, value: piece, offset: text.indexOf(piece), detector: 'ner' })];

const redact = (text: string, knownValues: KnownValue[], detectors = [] as ((t: string) => Entity[])[]) =>
  new PiiShield({ detectors, knownValues }).redact(text).redactedText;

describe('a known value spelled exactly as given is always replaced', () => {
  it('when a longer finding overlaps only its end', () => {
    const text = 'Erika Beispiel Weg 3, 1010 Wien';

    expect(redact(text, [person], [span('Beispiel Weg 3, 1010 Wien')])).toBe('⟦PERSON_1⟧ ⟦ADDRESS_1⟧');
  });

  it('when a longer finding overlaps only its start', () => {
    expect(redact('Altes Gasthaus Erika Beispiel', [person], [span('Altes Gasthaus Erika', EntityType.Other)])).toBe(
      '⟦OTHER_1⟧ ⟦PERSON_1⟧',
    );
  });

  it('when two known values overlap', () => {
    const address: KnownValue = { value: 'Beispiel Weg 3, 1010 Wien', type: EntityType.Address };

    expect(redact('Erika Beispiel Weg 3, 1010 Wien', [person, address])).toBe('⟦PERSON_1⟧ ⟦ADDRESS_1⟧');
  });

  it('restores the original text after such an overlap', () => {
    const shield = new PiiShield({ detectors: [span('Beispiel Weg 3')], knownValues: [person] });
    const result = shield.redact('An Erika Beispiel Weg 3 senden.');

    expect(shield.restore(result.redactedText, result).text).toBe('An Erika Beispiel Weg 3 senden.');
  });

  it.each([
    ['between underscores', 'Scan_Erika Beispiel_2026', 'Scan_⟦PERSON_1⟧_2026'],
    ['with a soft hyphen in the text', 'Frau Erika Bei­spiel!', 'Frau ⟦PERSON_1⟧!'],
    ['with a zero-width space in the text', 'Erika​ Beispiel!', '⟦PERSON_1⟧!'],
  ])('%s', (_, text, expected) => {
    expect(redact(text, [person])).toBe(expected);
  });

  it('when the text holds the accent as a separate character', () => {
    const value = 'José Muster'.normalize('NFC');
    const text = `an ${value.normalize('NFD')} persönlich`;
    const result = new PiiShield({ detectors: [], knownValues: [{ value, type: 'PERSON' }] }).redact(text);

    expect(result.redactedText).toBe('an ⟦PERSON_1⟧ persönlich');
    expect(Object.values(result.mapping)).toEqual([value.normalize('NFD')]);
  });

  it('but still never inside a longer word or number', () => {
    expect(redact('Erika Beispielhaft, Erika Beispiel2', [person])).toBe('Erika Beispielhaft, Erika Beispiel2');
  });
});

describe('many occurrences of a known value', () => {
  it('stay fast', () => {
    const text = 'Erika Beispiel schreibt. '.repeat(40_000);
    const started = performance.now();
    const result = new PiiShield({ detectors: [], knownValues: [person] }).redact(text);

    expect(result.entities).toHaveLength(40_000);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
