import { afterEach, describe, expect, it } from 'vitest';

import {
  defaultDetectors,
  DetectionError,
  EntityExtractor,
  type EntityType,
  NER_LABELS,
  nerDetector,
  PiiShield,
} from '../src/index.js';
import { checkServiceConfig } from '../src/server/index.js';
import { readNer } from '../src/server/env.js';
import { serviceFromEnv } from '../src/server/config.js';
import { type MockNer, mockNer, findWords } from './support/ner-server.js';

// #30: the NER detector against a mock service (no model, no download). Synthetic data only.
const TOKEN = 'synthetic-ner-token-0123456789abcdef';
const MARK = 'Zzyzx Markierwert';

let mocks: MockNer[] = [];
afterEach(async () => {
  await Promise.all(mocks.map((m) => m.close()));
  mocks = [];
});
async function start(...args: Parameters<typeof mockNer>): Promise<MockNer> {
  const mock = await mockNer(...args);
  mocks.push(mock);

  return mock;
}

const LABELS = { 'Max Beispiel': 'person', 'Lindenweg 12': 'address', 'Beispiel Handels GmbH': 'organization' };
const find = (request: { body: { text: string; labels: string[] } }) =>
  findWords(request.body.text, LABELS).filter((hit) => request.body.labels.includes(hit.label));

async function failure(run: () => Promise<unknown>): Promise<DetectionError> {
  const error = await run().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DetectionError);

  return error as DetectionError;
}

describe('nerDetector', () => {
  it('sends text, labels and threshold with the bearer token, and maps answers to entities', async () => {
    const text = 'Absender: Beispiel Handels GmbH, Ansprechpartner Max Beispiel, Lindenweg 12.';
    const mock = await start((r) => find(r));
    const detector = nerDetector({
      url: `${mock.url}/`,
      token: TOKEN,
      labels: { person: 'PERSON', address: 'ADDRESS', organization: NER_LABELS.organization },
      threshold: 0.4,
    });

    const entities = await detector.detect(text);

    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0]).toMatchObject({
      method: 'POST',
      path: '/v1/ner',
      authorization: `Bearer ${TOKEN}`,
      body: { text, labels: ['person', 'address', 'organization'], threshold: 0.4 },
    });
    expect(entities.map((e) => [e.type, e.label, e.value, e.detector, e.confidence])).toEqual([
      ['OTHER', 'ORGANIZATION', 'Beispiel Handels GmbH', 'ner', 0.9],
      ['PERSON', undefined, 'Max Beispiel', 'ner', 0.9],
      ['ADDRESS', undefined, 'Lindenweg 12', 'ner', 0.9],
    ]);
    for (const e of entities) {
      expect(text.slice(e.offset, e.offset + e.value.length)).toBe(e.value);
    }
  });

  it('defaults to person and address labels', async () => {
    const mock = await start(() => []);
    await nerDetector({ url: mock.url, token: TOKEN }).detect('Brief');

    expect(mock.requests[0]?.body.labels).toEqual(['person', 'address']);
    expect(mock.requests[0]?.body.threshold).toBe(0.5);
  });

  it('turns code point offsets into UTF-16 offsets (emoji before the name) and trims spaces', async () => {
    const text = '😀😀 Gruß an Max Beispiel und mehr.';
    const mock = await start((r) => {
      const start = Array.from(r.body.text.slice(0, r.body.text.indexOf('Max'))).length;

      return [{ start: start - 1, end: start + Array.from('Max Beispiel').length + 1, label: 'person', score: 0.8 }];
    });

    const [entity] = await nerDetector({ url: mock.url, token: TOKEN }).detect(text);

    expect(entity?.value).toBe('Max Beispiel');
    expect(text.slice(entity?.offset, (entity?.offset ?? 0) + (entity?.value.length ?? 0))).toBe('Max Beispiel');
  });

  it('long texts go out in overlapping chunks; findings across the chunk border are found once, at the right place', async () => {
    const filler = 'Das Wetter ist heute schön und wir gehen spazieren. ';
    const text = `😀😀 ${filler.repeat(8)}Max Beispiel wohnt am Lindenweg 12 in der Stadt. ${filler.repeat(8)}Max Beispiel ist zurück. ${filler.repeat(3)}`;
    const mock = await start((r) => find(r));
    const detector = nerDetector({ url: mock.url, token: TOKEN, chunkSize: 200 });

    const entities = await detector.detect(text);

    expect(mock.requests.length).toBeGreaterThan(3);
    for (const r of mock.requests) {
      expect(Array.from(r.body.text).length).toBeLessThanOrEqual(200);
    }
    const people = entities.filter((e) => e.type === 'PERSON');
    expect(people.map((e) => e.offset)).toEqual([text.indexOf('Max Beispiel'), text.lastIndexOf('Max Beispiel')]);
    expect(entities.filter((e) => e.type === 'ADDRESS').map((e) => e.offset)).toEqual([text.indexOf('Lindenweg 12')]);
    expect(new Set(entities.map((e) => `${e.type}${String(e.offset)}`)).size).toBe(entities.length);
  });

  it('merges duplicates with rule findings: one entity per span, names without salutation come from NER', async () => {
    const text = 'Herr Max Beispiel hat Post. Von Eva Fiktiv kam nichts.';
    const mock = await start((r) => findWords(r.body.text, { 'Max Beispiel': 'person', 'Eva Fiktiv': 'person' }, 0.95));
    const extractor = new EntityExtractor({
      detectors: [...defaultDetectors(), nerDetector({ url: mock.url, token: TOKEN })],
    });

    const entities = await extractor.extractAsync(text);

    expect(entities.filter((e) => e.value === 'Max Beispiel')).toHaveLength(1);
    expect(entities.some((e) => e.value === 'Eva Fiktiv' && e.detector === 'ner')).toBe(true);
    const shield = new PiiShield({ detectors: [nerDetector({ url: mock.url, token: TOKEN })] });
    const redacted = await shield.redactAsync(text);
    expect(redacted.redactedText).not.toContain('Eva Fiktiv');
  });

  it('organizations become ⟦ORGANIZATION_n⟧ placeholders', async () => {
    const mock = await start((r) => find(r));
    const shield = new PiiShield({
      detectors: [nerDetector({ url: mock.url, token: TOKEN, labels: { organization: NER_LABELS.organization } })],
    });

    const result = await shield.redactAsync('Absender: Beispiel Handels GmbH, Lindenweg 12.');

    expect(result.redactedText).toBe('Absender: ⟦ORGANIZATION_1⟧, Lindenweg 12.');
  });

  it('is async: the synchronous APIs refuse it before anything is sent', async () => {
    const mock = await start(() => []);
    const shield = new PiiShield({ detectors: [nerDetector({ url: mock.url, token: TOKEN })] });

    expect(() => shield.redact('Brief')).toThrow(TypeError);
    expect(mock.requests).toHaveLength(0);
  });

  it('an empty text sends nothing', async () => {
    const mock = await start(() => []);

    expect(await nerDetector({ url: mock.url, token: TOKEN }).detect('  \n ')).toEqual([]);
    expect(mock.requests).toHaveLength(0);
  });

  it('a caller abort rejects with the signal reason', async () => {
    const mock = await start(() => 'handled'); // never answers
    const controller = new AbortController();
    const running = nerDetector({ url: mock.url, token: TOKEN }).detect('Brief', { signal: controller.signal });
    const reason = new Error('stop');
    controller.abort(reason);

    await expect(running).rejects.toBe(reason);
  });
});

describe('nerDetector fails closed', () => {
  const text = `Brief an ${MARK}.`;

  it('service not reachable', async () => {
    const mock = await start(() => []);
    const { url } = mock;
    await mock.close();

    const error = await failure(() => nerDetector({ url, token: TOKEN }).detect(text));

    expect(error.code).toBe('DETECTION_MODEL_UNREACHABLE');
  });

  it('timeout', async () => {
    const mock = await start(() => 'handled');

    const error = await failure(() => nerDetector({ url: mock.url, token: TOKEN, timeoutMs: 50 }).detect(text));

    expect(error.code).toBe('DETECTION_MODEL_UNREACHABLE');
  });

  it.each([400, 401, 500, 503])('HTTP %i', async (status) => {
    const mock = await start((r, res) => {
      res.statusCode = status;
      res.end(`error for ${r.body.text}`); // a careless service echoes the request
      return 'handled';
    });

    const error = await failure(() => nerDetector({ url: mock.url, token: TOKEN }).detect(text));

    expect(error.code).toBe('DETECTION_MODEL_UNREACHABLE');
    expect(error.message).toContain(`HTTP ${String(status)}`);
  });

  it('a redirect is not followed', async () => {
    const mock = await start((_r, res) => {
      res.statusCode = 307;
      res.setHeader('location', 'http://127.0.0.1:9/elsewhere');
      res.end();
      return 'handled';
    });

    expect((await failure(() => nerDetector({ url: mock.url, token: TOKEN }).detect(text))).code).toBe(
      'DETECTION_MODEL_UNREACHABLE',
    );
  });

  it.each<[string, string]>([
    ['not JSON', 'oops'],
    ['not a list', '{"entities":[]}'],
    ['an entry that is no object', '[1]'],
    ['an unknown label', '[{"start":0,"end":3,"label":"secret","score":0.9}]'],
    ['offsets outside the text', '[{"start":0,"end":9999,"label":"person","score":0.9}]'],
    ['an empty range', '[{"start":3,"end":3,"label":"person","score":0.9}]'],
    ['a score above 1', '[{"start":0,"end":3,"label":"person","score":7}]'],
    ['offsets that are no integers', '[{"start":0.5,"end":3,"label":"person","score":0.9}]'],
    ['a missing score', '[{"start":0,"end":3,"label":"person"}]'],
  ])('unusable answer: %s', async (_case, body) => {
    const mock = await start((_r, res) => {
      res.setHeader('content-type', 'application/json').end(body);
      return 'handled';
    });

    const error = await failure(() => nerDetector({ url: mock.url, token: TOKEN }).detect(text));

    expect(error.code).toBe('DETECTION_INVALID_ANSWER');
  });

  it('one failing chunk fails the whole detection (no partial result)', async () => {
    let n = 0;
    const mock = await start((r, res) => {
      n += 1;
      if (n === 3) {
        res.statusCode = 500;
        res.end();
        return 'handled';
      }
      return find(r);
    });
    const long = 'Max Beispiel schreibt einen langen Brief. '.repeat(40);

    await failure(() => nerDetector({ url: mock.url, token: TOKEN, chunkSize: 200 }).detect(long));
  });

  it('a text that needs too many chunks is refused before anything is sent', async () => {
    const mock = await start(() => []);

    const error = await failure(() =>
      nerDetector({ url: mock.url, token: TOKEN, chunkSize: 100 }).detect('wort '.repeat(2000)),
    );

    expect(error.code).toBe('DETECTION_TEXT_TOO_LONG');
    expect(mock.requests).toHaveLength(0);
  });
});

describe('no plain text in errors', () => {
  it('the marked value appears in no message, cause, name or serialization, also when the service echoes it', async () => {
    const text = `Brief an ${MARK}, Lindenweg 12.`;
    const echo = await start((r, res) => {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: r.body.text }));
      return 'handled';
    });
    const garbage = await start((r, res) => {
      res.end(`not json ${r.body.text}`);
      return 'handled';
    });
    const down = await start(() => []);
    const downUrl = down.url;
    await down.close();

    for (const url of [echo.url, garbage.url, downUrl]) {
      const error = await failure(() => nerDetector({ url, token: TOKEN }).detect(text));

      const printed = [
        error.message,
        error.name,
        String(error),
        JSON.stringify(error),
        String(error.cause),
        error.stack ?? '',
      ].join('\n');
      expect(error.cause).toBeUndefined();
      expect(printed).not.toContain('Zzyzx');
      expect(printed).not.toContain('Markierwert');
      expect(printed).not.toContain(TOKEN);
      expect(printed).not.toContain('127.0.0.1');
    }
  });

  it('invalid options are refused without quoting the URL or the token', () => {
    const secret = 'http://user:hunter2@internal.example/path';
    for (const make of [
      () => nerDetector({ url: secret, token: TOKEN }),
      () => nerDetector({ url: 'ftp://internal.example', token: TOKEN }),
      () => nerDetector({ url: 'not a url', token: TOKEN }),
      () => nerDetector({ url: 'http://internal.example', token: '' }),
      () => nerDetector({ url: 'http://internal.example', token: TOKEN, threshold: 2 }),
      () => nerDetector({ url: 'http://internal.example', token: TOKEN, timeoutMs: 0 }),
      () => nerDetector({ url: 'http://internal.example', token: TOKEN, chunkSize: 10 }),
      () => nerDetector({ url: 'http://internal.example', token: TOKEN, labels: {} }),
      () => nerDetector({ url: 'http://internal.example', token: TOKEN, labels: { person: 'NOPE' as EntityType } }),
    ]) {
      let error: unknown;
      try {
        make();
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain('hunter2');
      expect((error as Error).message).not.toContain('internal.example');
      expect((error as Error).message).not.toContain(TOKEN);
    }
  });
});

describe('server configuration', () => {
  it('reads PII_SHIELD_NER_* and rejects bad values by variable name', () => {
    const get = (env: Record<string, string>) => (name: string) => env[name];

    expect(readNer(get({}))).toBeUndefined();
    expect(
      readNer(
        get({
          PII_SHIELD_NER_URL: 'http://ner:8089',
          PII_SHIELD_NER_TOKEN: TOKEN,
          PII_SHIELD_NER_LABELS: 'person, location, organization',
          PII_SHIELD_NER_THRESHOLD: '0.7',
          PII_SHIELD_NER_TIMEOUT_MS: '5000',
        }),
      ),
    ).toMatchObject({
      threshold: 0.7,
      timeoutMs: 5000,
      labels: { person: 'PERSON', address: 'ADDRESS', organization: { type: 'OTHER' } },
    });
    expect(() => readNer(get({ PII_SHIELD_NER_URL: 'http://ner:8089' }))).toThrow('PII_SHIELD_NER_TOKEN');
    expect(() =>
      readNer(
        get({
          PII_SHIELD_NER_URL: 'http://ner:8089',
          PII_SHIELD_NER_TOKEN: TOKEN,
          PII_SHIELD_NER_LABELS: 'person,secret',
        }),
      ),
    ).toThrow('PII_SHIELD_NER_LABELS');
    expect(() =>
      readNer(
        get({ PII_SHIELD_NER_URL: 'http://ner:8089', PII_SHIELD_NER_TOKEN: TOKEN, PII_SHIELD_NER_THRESHOLD: '1.5' }),
      ),
    ).toThrow('PII_SHIELD_NER_THRESHOLD');
    expect(() => readNer(get({ PII_SHIELD_NER_URL: 'ftp://x', PII_SHIELD_NER_TOKEN: TOKEN }))).toThrow(
      'PII_SHIELD_NER_URL',
    );
  });

  it('the service offers NER as model-based detection; a down service fails the request closed (502)', async () => {
    const mock = await start((r) => find(r));
    const service = await serviceFromEnv({ PII_SHIELD_NER_URL: mock.url, PII_SHIELD_NER_TOKEN: TOKEN });
    expect(service.api.modelDetection).toBe(true);

    const redacted = await service.api.handle({
      method: 'POST',
      path: '/v1/redact',
      body: { text: 'Ansprechpartner Max Beispiel, Lindenweg 12.', detection: 'model' },
      remoteAddress: '127.0.0.1',
    });
    expect(redacted.status).toBe(200);
    expect((redacted.body as { text: string }).text).toBe('Ansprechpartner ⟦PERSON_1⟧, ⟦ADDRESS_1⟧.');

    await mock.close();
    const down = await service.api.handle({
      method: 'POST',
      path: '/v1/redact',
      body: { text: `Brief an ${MARK}`, detection: 'both' },
      remoteAddress: '127.0.0.1',
    });
    expect(down.status).toBe(502);
    expect(JSON.stringify(down.body)).not.toContain('Zzyzx');
    await service.close();
  });

  it('doctor checks the NER service: configuration, plain HTTP to a named host, and with connect the health endpoint', async () => {
    const mock = await start(() => []);
    const base = { PII_SHIELD_NER_TOKEN: TOKEN };
    const nerFindings = async (env: Record<string, string>, connect = false) =>
      (await checkServiceConfig({ ...env }, { connect })).filter((f) => f.check === 'ner' || f.check === 'connect-ner');

    expect(await nerFindings({})).toEqual([]);
    expect(await nerFindings({ ...base, PII_SHIELD_NER_URL: mock.url })).toMatchObject([
      { severity: 'ok', check: 'ner' },
    ]);
    expect(await nerFindings({ ...base, PII_SHIELD_NER_URL: 'http://ner.example.com:8089' })).toMatchObject([
      { severity: 'warning' },
    ]);
    expect(await nerFindings({ ...base, PII_SHIELD_NER_URL: 'http://ner:8089' })).toMatchObject([{ severity: 'ok' }]);
    expect(await nerFindings({ PII_SHIELD_NER_URL: mock.url })).toMatchObject([{ severity: 'error', check: 'ner' }]);
    expect(await nerFindings({ ...base, PII_SHIELD_NER_URL: mock.url }, true)).toMatchObject([
      { check: 'ner' },
      { severity: 'ok', check: 'connect-ner' },
    ]);

    const url = mock.url;
    await mock.close();
    const gone = await nerFindings({ ...base, PII_SHIELD_NER_URL: url }, true);
    expect(gone.at(-1)).toMatchObject({ severity: 'error', check: 'connect-ner' });
    expect(JSON.stringify(gone)).not.toContain(TOKEN);
    expect(JSON.stringify(gone)).not.toContain('127.0.0.1');
  });
});
