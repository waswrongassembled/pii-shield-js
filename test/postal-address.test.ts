import { describe, expect, it } from 'vitest';

import { PiiShield, PostalAddressDetector } from '../src/index.js';
import { loadFixture } from './support/fixtures.js';

// #31: DE/AT address rules. Synthetic examples only.
const detector = new PostalAddressDetector();
const values = (text: string): string[] => detector.detect(text).map((e) => e.value);

const positive: [string, string, string][] = [
  ['DE: five-digit postcode and place', 'Musterweg 3\n10115 Beispielstadt', 'Musterweg 3\n10115 Beispielstadt'],
  [
    'DE: street ending -str. with house number suffix',
    'Gartenstr. 12a\n50667 Beispielstadt',
    'Gartenstr. 12a\n50667 Beispielstadt',
  ],
  ['DE: house number range', 'Lindenallee 12-14\n80331 Beispielstadt', 'Lindenallee 12-14\n80331 Beispielstadt'],
  ['DE: -damm and -ring', 'Kurfürstendamm 7\n10707 Beispielstadt', 'Kurfürstendamm 7\n10707 Beispielstadt'],
  ['AT: four-digit postcode and -gasse', 'Rosengasse 4\n1030 Wien', 'Rosengasse 4\n1030 Wien'],
  ['AT: Stiege and Top', 'Rosengasse 4, Stg. 2/Top 5\n1030 Wien', 'Rosengasse 4, Stg. 2/Top 5\n1030 Wien'],
  ['AT: Stiege, Tür written out', 'Hauptplatz 9 Stiege 1 Tür 14\n8010 Graz', 'Hauptplatz 9 Stiege 1 Tür 14\n8010 Graz'],
  ['AT: stair/floor/door as numbers', 'Parkgasse 2/3/14\n1030 Wien', 'Parkgasse 2/3/14\n1030 Wien'],
  ['AT: Vienna district name', 'Rosengasse 4\n1030 Wien-Landstraße', 'Rosengasse 4\n1030 Wien-Landstraße'],
  ['AT: country prefix', 'Rosengasse 4\nA-1030 Wien', 'Rosengasse 4\nA-1030 Wien'],
  ['Postfach', 'Postfach 1234\n6900 Bregenz', 'Postfach 1234\n6900 Bregenz'],
  ['Postfach, DE with a long number', 'Postfach 101234\n50667 Beispielstadt', 'Postfach 101234\n50667 Beispielstadt'],
  [
    'c/o line is part of the address',
    'Familie Muster\nc/o Maria Beispiel\nLindenweg 12\n6900 Bregenz',
    'c/o Maria Beispiel\nLindenweg 12\n6900 Bregenz',
  ],
  [
    'multi-line block in a letterhead of a private sender',
    'Beispiel GmbH\nGartengasse 5\n8990 Beispieldorf\n\nSehr geehrte Damen und Herren',
    'Gartengasse 5\n8990 Beispieldorf',
  ],
  [
    'one-line address after a comma in running text',
    'Mieter: Anton Beispiel, Rosenweg 12, 12345 Beispielstadt, seit 2020.',
    'Rosenweg 12, 12345 Beispielstadt',
  ],
  [
    'one-line address after an introducing word',
    'Er ist wohnhaft Gartengasse 5, 8990 Beispieldorf, und zahlt.',
    'Gartengasse 5, 8990 Beispieldorf',
  ],
  [
    'one-line address with Stiege/Top and "am"-place',
    'Sitz: Rosengasse 4/2/14, 1030 Wien. Weiter',
    'Rosengasse 4/2/14, 1030 Wien',
  ],
];

const negative: [string, string][] = [
  ['DE: postcode without street line', '10115 Beispielstadt'],
  ['DE: street word without a house number', 'Gartenstraße\n50667 Beispielstadt'],
  ['AT: amount that looks like a postcode', 'Betrag 12\n1500 Euro offen'],
  ['AT: year before a month', 'Seite 5\n2026 Dezember'],
  ['AT: time of day as postcode', 'Termin Nr. 7\n1430 Uhr'],
  [
    'date as house number',
    'Rechnung vom 12.03.2026\n6900 Bregenz'.replace('Rechnung vom ', 'Datum ').replace('12.03.2026', '12.03.'),
  ],
  ['Postfach without postcode line', 'Postfach 1234\n\n\n\n6900 Bregenz'],
  ['stiege word alone', 'Stiege 2\nTop 5'],
  ['c/o line without street', 'c/o Maria Beispiel\n6900 Bregenz'],
  ['one-line address at the start of a line stays (letterhead)', 'Hauptplatz 1, 6999 Musterstadt'],
  ['one-line: street word that is no street', 'Dort, Hauptfach 3, 6999 Musterstadt'],
  ['one-line: amount after a street-like word', 'Preis: Gartenweg 5, 2026 Euro'],
  ['one-line: no postcode', 'Mieter: Anton Beispiel, Rosenweg 12, im Haus'],
];

describe('PostalAddressDetector, DE/AT rules (#31)', () => {
  it.each(positive)('finds: %s', (_case, text, expected) => {
    expect(values(text)).toEqual([expected]);
  });

  it.each(negative)('finds nothing: %s', (_case, text) => {
    expect(values(text)).toEqual([]);
  });

  it('offsets slice the value out of the text', () => {
    const text = 'Mieter: Anton Beispiel, Rosenweg 12, 12345 Beispielstadt\nc/o X\nLindenweg 12\n6900 Bregenz';
    const entities = detector.detect(text);

    expect(entities).toHaveLength(2);
    for (const e of entities) {
      expect(text.slice(e.offset, e.offset + e.value.length)).toBe(e.value);
    }
  });

  describe('authority letterhead stays as before', () => {
    const head = 'Bezirkshauptmannschaft Musterstadt\nAbteilung Verkehrsrecht\n';

    it('one-line address of the authority is kept', () => {
      expect(values(`${head}Hauptplatz 1, 6999 Musterstadt\n\nHerrn\nJohann Beispielmann`)).toEqual([]);
    });

    it('two-line address of the authority is found as before, without the extensions', () => {
      // as before: two-line "Hauptplatz 1 / 6999 Musterstadt" is an address (PHP behaviour) ...
      expect(values(`${head}Hauptplatz 1\n6999 Musterstadt\n\nHerrn`)).toEqual(['Hauptplatz 1\n6999 Musterstadt']);
      // ... but a range, Postfach or country prefix is not, as before
      expect(values(`${head}Postfach 101234\n6999 Musterstadt\n\nHerrn`)).toEqual([]);
      expect(values(`${head}Hauptplatz 1-3\n6999 Musterstadt\n\nHerrn`)).toEqual([]);
    });

    it('the same Postfach outside an authority letterhead is found', () => {
      expect(values('Beispiel GmbH\nAbteilung Einkauf\nPostfach 101234\n6999 Musterstadt\n\nHerrn')).toEqual([
        'Postfach 101234\n6999 Musterstadt',
      ]);
    });

    it('the recipient block below the letterhead is found', () => {
      expect(
        values(`${head}Hauptplatz 1, 6999 Musterstadt\n\nHerrn\nJohann Beispielmann\nRosengasse 4/2\n1030 Wien`),
      ).toEqual(['Rosengasse 4/2\n1030 Wien']);
    });
  });

  it('letter 03-anonymverfuegung (PHP: model-only): the one-line address is now redacted, the authority letterhead kept', () => {
    const letter = loadFixture('letters').letters.find((l) => l.name === '03-anonymverfuegung');
    expect(letter).toBeDefined();
    const result = new PiiShield().redact(letter?.text ?? '');

    expect(result.redactedText).not.toContain('Gartengasse 5');
    expect(result.redactedText).not.toContain('8990 Beispieldorf');
    expect(result.redactedText).toContain('Rathausplatz 2, 8999 Musterhausen');
    expect(result.entities.filter((e) => e.type === 'ADDRESS').map((e) => e.value)).toEqual([
      'Gartengasse 5, 8990 Beispieldorf',
    ]);
  });
});
