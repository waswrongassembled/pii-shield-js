import { describe, expect, it } from 'vitest';

import { type AsyncDetector, createEntity, type Entity, EntityType } from '../src/index.js';
import { inSections } from '../src/internal/sections.js';
import { serviceApi, TOKEN } from './support/service.js';

// Every name here is invented.
const NAME = 'Erika Beispiel';

/** Like a remote NER service: finds NAME, but gives up on long inputs (its time limit). */
function limitedDetector(limit: number, calls: number[] = []): AsyncDetector {
  return {
    async: true,
    name: 'ner',
    detect: (text: string): Promise<Entity[]> => {
      calls.push(text.length);
      if (text.length > limit) {
        return Promise.reject(new Error('too long'));
      }

      return Promise.resolve(
        Array.from(text.matchAll(new RegExp(NAME, 'g')), (m) =>
          createEntity({ type: EntityType.Person, value: m[0], offset: m.index, detector: 'ner' }),
        ),
      );
    },
  };
}

const filler = (length: number): string => 'Ein Satz ohne Angaben.\n'.repeat(Math.ceil(length / 23)).slice(0, length);

describe('inSections', () => {
  it('gives a long text to the detector in pieces and reports each finding once, at its place', async () => {
    const calls: number[] = [];
    // Names at the start, around the first section boundary (several positions) and at the end.
    let text = filler(70_000);
    const places = [0, 19_400, 19_700, 19_990, 20_100, 45_000, 70_000 - NAME.length];
    for (const at of places) {
      text = text.slice(0, at) + NAME + text.slice(at + NAME.length);
    }
    const found = await inSections(limitedDetector(20_000, calls)).detect(text);

    expect(found.map((e) => e.offset)).toEqual(places);
    expect(found.every((e) => text.slice(e.offset, e.offset + e.value.length) === e.value)).toBe(true);
    expect(calls.length).toBeGreaterThan(3);
  });

  it('passes a short text through unchanged', async () => {
    const calls: number[] = [];
    await inSections(limitedDetector(20_000, calls)).detect('kurz');

    expect(calls).toEqual([4]);
  });

  it('copes with a text without any space', async () => {
    const calls: number[] = [];
    await inSections(limitedDetector(20_000, calls)).detect('😀'.repeat(30_000));

    expect(Math.max(...calls)).toBeLessThanOrEqual(20_000);
  });
});

describe('the service with long texts', () => {
  const call = (path: string, body: Record<string, unknown>) =>
    serviceApi({ modelDetector: () => limitedDetector(20_000) }).handle({
      method: 'POST',
      path,
      body,
      authorization: `Bearer ${TOKEN}`,
    });

  it('redacts a text of 250,000 characters with one placeholder per value', async () => {
    const text = `${NAME}\n${filler(250_000)}\n${NAME}, SVNR 4568 150392`;
    const response = await call('/v1/redact', { text, detection: 'both' });
    const redacted = (response.body as { text: string }).text;

    expect(response.status).toBe(200);
    expect(redacted.startsWith('⟦PERSON_1⟧\n')).toBe(true);
    expect(redacted.endsWith('⟦PERSON_1⟧, SVNR ⟦SVNR_1⟧')).toBe(true);
    expect(redacted).not.toContain(NAME);
  });

  it('handles 1,000,000 characters and refuses more', async () => {
    expect((await call('/v1/mask', { text: filler(1_000_000) })).status).toBe(200);
    const refused = await call('/v1/mask', { text: 'x'.repeat(1_000_001) });

    expect(refused).toEqual({ status: 400, body: { error: '"text" is longer than 1000000 characters.' } });
  });
});
