import { describe, expect, it } from 'vitest';

import { checkResidual, EntityType, PiiShield } from '../src/index.js';
import { serviceApi, TOKEN } from './support/service.js';

// All values are invented; IBAN, SVNR and tax ID carry valid check digits.
const IBAN = 'AT61 1904 3002 3457 3201';

const types = (text: string, options = {}) => checkResidual(text, options).findings.map((f) => f.type);

describe('checkResidual', () => {
  it.each([
    [`Konto ${IBAN}`, EntityType.Iban],
    ['Steuernummer 46 123/4567', EntityType.TaxNumber],
    ['SVNR 4568 150392', EntityType.AtSvnr],
    ['Reisepass P4417093', EntityType.IdDocument],
    ['geboren am 15.03.1992', EntityType.BirthDate],
    ['Tel. 0664 1234567', EntityType.Phone],
    ['mail an test.person@example.com', EntityType.Email],
  ])('reports %j', (text, type) => {
    const result = checkResidual(text);

    expect(result.clean).toBe(false);
    expect(result.findings.map((f) => f.type)).toEqual([type]);
  });

  it('reports position and length in the given text, never anything else', () => {
    const text = `Bitte auf ${IBAN} zahlen.`;
    const [finding] = checkResidual(text).findings;

    expect(finding).toEqual({ type: 'IBAN', start: 10, end: 10 + IBAN.length });
  });

  it('runs no name or address recognition', () => {
    expect(checkResidual('Herr Max Muster, Musterweg 1, 1010 Wien, Aktenzeichen AB-123/4')).toEqual({
      clean: true,
      findings: [],
    });
  });

  it('finds known values of any type', () => {
    const knownValues = [{ value: 'Erika Beispiel', type: EntityType.Person }];

    expect(types('Gruß an erika beispiel', { knownValues })).toEqual(['PERSON']);
  });

  it('honours the allowlist, but not against a known value', () => {
    const text = 'Rückfragen an office@example.com';
    const allowlist = ['office@example.com'];

    expect(types(text, { allowlist })).toEqual([]);
    expect(types(text, { allowlist, knownValues: [{ value: 'office@example.com', type: 'EMAIL' }] })).toEqual([
      'EMAIL',
    ]);
  });

  it('keeps the contact of an authority unless told otherwise, like redaction', () => {
    const text = 'Sie erreichen uns im Finanzamt unter 01 5123456.';

    expect(types(text)).toEqual([]);
    expect(types(text, { keepAuthorityContacts: false })).toEqual(['PHONE']);
  });

  it.each([
    '⟦IBAN_1⟧, ⟦ID_DOCUMENT_1⟧, geboren am ⟦BIRTH_DATE_1⟧',
    '[[iban 1]], ⟦PERSON\\_2⟧, [[PHONE_1]]',
    '⟦INSURANCE_NUMBER_1⟧',
  ])('does not count placeholders, not even where a known value is part of one: %j', (text) => {
    const knownValues = ['iban', 'document', 'person', 'phone', 'insurance'].map((value) => ({
      value,
      type: EntityType.Other,
    }));

    expect(checkResidual(text, { knownValues })).toEqual({ clean: true, findings: [] });
  });

  it('does not treat other double brackets as a placeholder', () => {
    expect(types(`[[Konto ${IBAN} 1]]`)).toEqual(['IBAN']);
  });

  it('is clean for the output of a redaction', () => {
    const text = `Konto ${IBAN}, SVNR 4568 150392, Reisepass P4417093, Tel. 0664 1234567.`;

    expect(checkResidual(new PiiShield().redact(text).redactedText).clean).toBe(true);
  });
});

describe('POST /v1/verify', () => {
  const call = (body: Record<string, unknown>) =>
    serviceApi().handle({ method: 'POST', path: '/v1/verify', body, authorization: `Bearer ${TOKEN}` });

  it('answers with types and positions, without any value', async () => {
    const response = await call({
      text: `⟦PERSON_1⟧, ${IBAN}, Kundin Erika Beispiel`,
      knownValues: [{ value: 'Erika Beispiel', type: 'PERSON' }],
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      clean: false,
      findings: [
        { type: 'IBAN', start: 12, end: 36 },
        { type: 'PERSON', start: 45, end: 59 },
      ],
    });
  });

  it('validates its body like the other operations', async () => {
    expect((await call({ text: 1 })).status).toBe(400);
    expect((await call({ text: 'x', knownValues: 'x' })).status).toBe(400);
    expect((await call({ text: 'x', keepAuthorityContacts: false })).body).toEqual({ clean: true, findings: [] });
  });

  it('needs the token and the method POST', async () => {
    const api = serviceApi();

    expect((await api.handle({ method: 'POST', path: '/v1/verify', body: { text: 'x' } })).status).toBe(401);
    expect(
      (await api.handle({ method: 'GET', path: '/v1/verify', body: null, authorization: `Bearer ${TOKEN}` })).status,
    ).toBe(405);
  });
});
