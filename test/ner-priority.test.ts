import { describe, expect, it } from 'vitest';

import type { AsyncDetector } from '../src/detector.js';
import { createEntity, type Entity } from '../src/entity.js';
import { defaultDetectors, EntityExtractor } from '../src/entity-extractor.js';
import { EntityType } from '../src/entity-type.js';

// #39: a NER span must not displace a rule hit of a fixed form. Synthetic text only.

/** A stand-in for the NER detector: it reports the given spans under the name `ner`. */
function ner(text: string, spans: [string, EntityType, number?][]): AsyncDetector {
  return {
    async: true,
    detect: () =>
      Promise.resolve(
        spans.map(([value, type, confidence = 0.9]) =>
          createEntity({ type, value, offset: text.indexOf(value), confidence, detector: 'ner' }),
        ),
      ),
  };
}

async function extract(text: string, spans: [string, EntityType, number?][]): Promise<Entity[]> {
  return new EntityExtractor({ detectors: [...defaultDetectors(), ner(text, spans)] }).extractAsync(text);
}

const values = (entities: Entity[], type: EntityType): string[] =>
  entities.filter((e) => e.type === type).map((e) => e.value);

describe('NER spans and rule hits of a fixed form (#39)', () => {
  it('a longer NER person span around a phone number leaves the phone number whole', async () => {
    const text = 'Rückfragen an Erika Musterfrau, Tel. 030 1234567, bitte bis Freitag.';
    const entities = await extract(text, [['Erika Musterfrau, Tel. 030 1234567', EntityType.Person]]);

    expect(values(entities, EntityType.Phone)).toEqual(['030 1234567']);
    // the text in front of the hit stays covered
    expect(values(entities, EntityType.Person)).toEqual(['Erika Musterfrau, Tel.']);
  });

  it('keeps the text around the rule hit covered: a NER address around an e-mail address keeps both ends', async () => {
    const text = 'Anschrift: Musterweg 5, 12345 Beispielstadt, erika@example.org, Deutschland.';
    const entities = await extract(text, [
      ['Musterweg 5, 12345 Beispielstadt, erika@example.org, Deutschland', EntityType.Address],
    ]);

    expect(values(entities, EntityType.Email)).toEqual(['erika@example.org']);
    expect(values(entities, EntityType.Address)).toEqual(
      expect.arrayContaining(['Musterweg 5, 12345 Beispielstadt', 'Deutschland']),
    );
    for (const e of entities) {
      expect(text.slice(e.offset, e.offset + e.value.length)).toBe(e.value);
    }
  });

  it('a NER span of the same length as an IBAN hit does not cost the IBAN', async () => {
    const iban = 'AT61 1904 3002 3457 3201';
    const text = `Konto ${iban} bitte prüfen.`;
    const entities = await extract(text, [[iban, EntityType.Other, 1]]);

    expect(values(entities, EntityType.Iban)).toEqual([iban]);
    expect(values(entities, EntityType.Other)).toEqual([]);
  });

  it('a NER span that overlaps a hit only at its edge is cut at the hit', async () => {
    const text = 'Geboren am 01.02.1980 in Beispielstadt.';
    const entities = await extract(text, [['01.02.1980 in Beispielstadt', EntityType.Address]]);

    expect(values(entities, EntityType.BirthDate)).toEqual(['01.02.1980']);
    expect(values(entities, EntityType.Address)).toEqual(['in Beispielstadt']);
  });

  it('without a fixed-form hit a NER span is unchanged, and a NER person still beats a shorter person rule', async () => {
    const text = 'Frau Erika Musterfrau schreibt.';
    const entities = await extract(text, [['Erika Musterfrau', EntityType.Person]]);

    expect(values(entities, EntityType.Person).join('|')).toContain('Erika Musterfrau');
  });
});
