import { describe, expect, it } from 'vitest';

import type { AsyncDetector } from '../src/detector.js';
import { createEntity, type Entity } from '../src/entity.js';
import { defaultDetectors, EntityExtractor } from '../src/entity-extractor.js';
import { EntityType } from '../src/entity-type.js';

// An address span ends after the house number, the postcode and place right after it stay readable:
// the span takes them in. Synthetic text only.

/** A stand-in for the NER detector: it reports the given spans under the name `ner`. */
function ner(text: string, spans: string[]): AsyncDetector {
  return {
    async: true,
    detect: () =>
      Promise.resolve(
        spans.map((value) =>
          createEntity({
            type: EntityType.Address,
            value,
            offset: text.indexOf(value),
            confidence: 0.9,
            detector: 'ner',
          }),
        ),
      ),
  };
}

async function addresses(text: string, spans: string[] = []): Promise<string[]> {
  const entities: Entity[] = await new EntityExtractor({
    detectors: [...defaultDetectors(), ner(text, spans)],
  }).extractAsync(text);

  return entities.filter((e) => e.type === EntityType.Address).map((e) => e.value);
}

describe('address spans take in the postcode and place that follow', () => {
  const cases: [string, string, string, string][] = [
    [
      'AT, one line, no comma',
      'Zustellung an Erika Muster, Musterweg 12 1234 Beispielort.',
      'Musterweg 12',
      'Musterweg 12 1234 Beispielort',
    ],
    [
      'AT, one line, comma',
      'Zustellung an Erika Muster, Musterweg 12, 1234 Beispielort.',
      'Musterweg 12',
      'Musterweg 12, 1234 Beispielort',
    ],
    [
      'DE, one line, no comma',
      'Erika Muster\nMusterstraße 5 12345 Beispielstadt\n\nBetreff: Antrag',
      'Musterstraße 5',
      'Musterstraße 5 12345 Beispielstadt',
    ],
    [
      'DE, one line, comma',
      'Erika Muster wohnt Musterstraße 5, 12345 Beispielstadt seit 2020.',
      'Musterstraße 5',
      'Musterstraße 5, 12345 Beispielstadt',
    ],
    [
      'AT, line break before the postcode',
      'Erika Muster\nMusterweg 12\n1234 Beispielort\n\nBetreff: Antrag',
      'Musterweg 12',
      'Musterweg 12\n1234 Beispielort',
    ],
    [
      'DE, country prefix',
      'Bei Erika Muster, Musterstraße 5 D-12345 Beispielstadt, abzugeben.',
      'Musterstraße 5',
      'Musterstraße 5 D-12345 Beispielstadt',
    ],
    [
      'AT, place with "am"',
      'Erika Muster, Musterweg 12 1234 Neudorf am Beispielsee, Österreich',
      'Musterweg 12',
      'Musterweg 12 1234 Neudorf am Beispielsee',
    ],
  ];

  it.each(cases)('%s', async (_name, text, span, expected) => {
    expect(await addresses(text, [span])).toContain(expected);
  });

  it('no NER: a street with house number, postcode and place in running text is found without a comma', async () => {
    expect(await addresses('Die Mieterin, wohnhaft in Musterweg 12 1234 Beispielort, beantragt')).toEqual([
      'Musterweg 12 1234 Beispielort',
    ]);
    expect(await addresses('Anschrift: Musterstraße 5 12345 Beispielstadt')).toEqual([
      'Musterstraße 5 12345 Beispielstadt',
    ]);
  });

  it('a number that is an amount, a time or a year with a month is no postcode', async () => {
    for (const tail of ['2026 Euro', '1500 Uhr', '2026 Januar']) {
      const text = `Erika Muster, Musterweg 12 ${tail} offen.`;
      expect(await addresses(text, ['Musterweg 12'])).toEqual(['Musterweg 12']);
    }
  });

  it('a lower-case word after the number is no place', async () => {
    expect(await addresses('Erika Muster, Musterweg 12 1234 und mehr.', ['Musterweg 12'])).toEqual(['Musterweg 12']);
  });

  it('without an address span nothing is extended', async () => {
    expect(await addresses('Rechnung 1234 Beispielort GmbH')).toEqual([]);
  });
});
