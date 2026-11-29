import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { main } from '../src/cli.js';
import { createEntity } from '../src/entity.js';
import { EntityType } from '../src/entity-type.js';
import { GoldFormatError, parseGold } from '../src/eval/gold.js';
import { formatReport, recognizers, runEval } from '../src/eval/run.js';
import { categoryOf, scoreDocument } from '../src/eval/score.js';
import { findWords, mockNer, type MockNer, type NerRequest } from './support/ner-server.js';

// #32: eval tool. Synthetic data only; MARK stands for a personal value that must never be printed.
const MARK = 'Zzyzx Markierwert';
const IBAN = 'AT61 1904 3002 3457 3201';

function line(id: string, text: string, spans: [string, string][], extra: object = {}): string {
  return JSON.stringify({
    id,
    text,
    spans: spans.map(([value, type]) => ({
      start: text.indexOf(value),
      end: text.indexOf(value) + value.length,
      type,
    })),
    ...extra,
  });
}

const GOLD = [
  line('a-1', `Sehr geehrter Herr ${MARK}, IBAN ${IBAN}.`, [
    [MARK, 'PERSON'],
    [IBAN, 'IBAN'],
  ]),
  line('a-2', `Mieter: ${MARK}, Kundennummer KD-1.`, [[MARK, 'PERSON']], {
    knownValues: [{ value: MARK, type: 'PERSON' }],
  }),
].join('\n');

// One span no detector finds (an organization): the whole system's recall is below 1.
const GOLD_WITH_MISS = `${GOLD}\n${line('a-3', 'Absender: Beispiel Handels GmbH', [['Beispiel Handels GmbH', 'ORGANIZATION']])}`;

describe('gold file', () => {
  it('parses documents, spans and known values', () => {
    const docs = parseGold(`${GOLD}\n\n`);

    expect(docs.map((d) => d.id)).toEqual(['a-1', 'a-2']);
    expect(docs[1]?.knownValues).toEqual([{ value: MARK, type: 'PERSON' }]);
  });

  it.each<[string, string]>([
    ['not JSON', `{"id": "x", "text": "${MARK}`],
    ['not an object', '[1]'],
    ['id with free text', JSON.stringify({ id: MARK, text: 't', spans: [] })],
    ['duplicate id', `${line('d', 't', [])}\n${line('d', 't', [])}`],
    ['span out of range', JSON.stringify({ id: 'x', text: MARK, spans: [{ start: 0, end: 999, type: 'PERSON' }] })],
    ['span with empty range', JSON.stringify({ id: 'x', text: MARK, spans: [{ start: 3, end: 3, type: 'PERSON' }] })],
    ['span type as free text', JSON.stringify({ id: 'x', text: MARK, spans: [{ start: 0, end: 2, type: MARK }] })],
    ['spans missing', JSON.stringify({ id: 'x', text: MARK })],
    [
      'known value of an unknown type',
      JSON.stringify({ id: 'x', text: 't', spans: [], knownValues: [{ value: MARK, type: MARK }] }),
    ],
    ['known values not a list', JSON.stringify({ id: 'x', text: MARK, spans: [], knownValues: MARK })],
    ['no documents', '\n\n'],
  ])('rejects %s without quoting the file', (_case, content) => {
    let error: unknown;
    try {
      parseGold(content);
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(GoldFormatError);
    expect((error as Error).message).not.toContain('Zzyzx');
    expect((error as Error).message).not.toContain('Markierwert');
  });

  it('names the line of the error', () => {
    expect(() => parseGold(`${line('ok', 't', [])}\nbroken`)).toThrow('line 2: not valid JSON');
  });
});

describe('scoring', () => {
  const text = 'Herr Max Muster, Rosenweg 12';
  const gold = [
    { start: 5, end: 15, type: 'PERSON' },
    { start: 17, end: 28, type: 'ADDRESS' },
  ];
  const person = (offset: number, value: string) => createEntity({ type: EntityType.Person, value, offset });

  it('maps types to report categories', () => {
    expect(categoryOf('PERSON')).toBe('person');
    expect(categoryOf('ID_NUMBER')).toBe('customer_number');
    expect(categoryOf('AUTHORITY')).toBe('organization');
    expect(categoryOf('SVNR')).toBe('other');
  });

  it('exact: identical span is found, a partial overlap is missed and counted as partial', () => {
    expect(text.slice(5, 15)).toBe('Max Muster');
    const exact = scoreDocument(gold, [person(5, 'Max Muster')], 'exact');
    expect(exact.counts.person).toEqual({ tp: 1, fn: 0, fp: 0, partial: 0 });

    const partial = scoreDocument(gold, [person(9, 'Muster')], 'exact');
    expect(partial.counts.person).toEqual({ tp: 0, fn: 1, fp: 1, partial: 1 });
    expect(partial.missed).toContainEqual({ category: 'person', start: 5, end: 15 });
  });

  it('overlap: a partial overlap is found, still counted as partial', () => {
    const result = scoreDocument(gold, [person(9, 'Muster')], 'overlap');

    expect(result.counts.person).toEqual({ tp: 1, fn: 0, fp: 0, partial: 1 });
  });

  it('a span of the wrong category is a miss and a false alarm', () => {
    const wrong = createEntity({ type: EntityType.Address, value: 'Max Muster', offset: 5 });
    const result = scoreDocument(gold, [wrong], 'overlap');

    expect(result.counts.person).toEqual({ tp: 0, fn: 1, fp: 0, partial: 0 });
    expect(result.counts.address).toEqual({ tp: 0, fn: 1, fp: 1, partial: 0 });
  });

  it('a detected span without any gold span is a false alarm', () => {
    const result = scoreDocument([], [person(0, 'Herr')], 'exact');

    expect(result.falseAlarms).toEqual([{ category: 'person', start: 0, end: 4 }]);
  });
});

describe('runEval', () => {
  it('measures per type and recognizer, with known values only for the known recognizer', async () => {
    const docs = parseGold(GOLD);
    const available = recognizers();
    const report = await runEval(docs, [available.rules, available.known, available.all], 'exact');
    const [rules, known, all] = report.recognizers;

    expect(report).toMatchObject({ documents: 2, goldSpans: 3 });
    expect(rules?.categories.iban).toMatchObject({ support: 1, tp: 1, recall: 1, precision: 1 });
    expect(known?.categories.person).toMatchObject({ support: 2, tp: 1, fn: 1, recall: 0.5 });
    expect(known?.categories.iban).toMatchObject({ tp: 0, fn: 1, recall: 0 });
    expect(all?.categories.person.tp).toBe(2);
    expect(all?.msPer1000Chars).toBeGreaterThanOrEqual(0);
    expect(all?.categories.organization).toMatchObject({ support: 0, recall: null, precision: null });
  });

  it('the report holds no text, only ids, categories and offsets', async () => {
    const docs = parseGold(GOLD);
    const available = recognizers();
    const report = await runEval(docs, [available.known], 'exact');

    const printed = JSON.stringify(report) + formatReport(report, { misses: true });
    expect(printed).not.toContain('Zzyzx');
    expect(printed).not.toContain('Markierwert');
    expect(printed).not.toContain('1904');
    const miss = report.recognizers[0]?.missed.find((m) => m.id === 'a-1' && m.type === 'iban');
    expect(miss).toBeDefined();
    expect(Number.isInteger(miss?.start) && Number.isInteger(miss?.end)).toBe(true);
  });
});

describe('pii-shield eval', () => {
  let dir: string;
  let out: string;
  let err: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pii-shield-eval-'));
    out = '';
    err = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out += String(chunk);

      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err += String(chunk);

      return true;
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function gold(content = GOLD): Promise<string> {
    const file = join(dir, 'gold.jsonl');
    await writeFile(file, content);

    return file;
  }

  it('prints a table of numbers; the marked value is never printed, not even with --misses', async () => {
    const file = await gold();

    expect(await main(['eval', '--gold', file, '--misses'], {})).toBe(0);
    expect(out).toContain('person');
    expect(out).toContain('recall%');
    expect(out).toContain('missed      a-1 iban');
    for (const printed of [out, err]) {
      expect(printed).not.toContain('Zzyzx');
      expect(printed).not.toContain('Markierwert');
      expect(printed).not.toContain('1904');
    }
  });

  it('--json prints the report; the default recognizers are rules, known and all', async () => {
    expect(await main(['eval', '--gold', await gold(), '--json', '--match', 'overlap'], {})).toBe(0);
    const report = JSON.parse(out) as { mode: string; recognizers: { recognizer: string }[] };

    expect(report.mode).toBe('overlap');
    expect(report.recognizers.map((r) => r.recognizer)).toEqual(['rules', 'known', 'all']);
    expect(out).not.toContain('Zzyzx');
  });

  it('--detectors selects recognizers', async () => {
    expect(await main(['eval', '--gold', await gold(), '--detectors', 'rules', '--json'], {})).toBe(0);

    expect((JSON.parse(out) as { recognizers: unknown[] }).recognizers).toHaveLength(1);
  });

  it('--fail-below exits 1 when a recall of the whole system is lower', async () => {
    const file = await gold(GOLD_WITH_MISS);

    expect(await main(['eval', '--gold', file, '--fail-below', '0.3'], {})).toBe(1);
    expect(err).toContain('recall of organization is below 0.3');
    expect(await main(['eval', '--gold', await gold(), '--fail-below', '1'], {})).toBe(0);
    expect(err).not.toContain('Zzyzx');
  });

  it('--baseline fails on a recall loss and passes on an equal run', async () => {
    const file = await gold(GOLD_WITH_MISS);
    await main(['eval', '--gold', file, '--json'], {});
    const baseline = join(dir, 'baseline.json');
    await writeFile(baseline, out);

    expect(await main(['eval', '--gold', file, '--baseline', baseline], {})).toBe(0);

    // a previous run that found the organization
    const better = JSON.parse(await readFile(baseline, 'utf8')) as {
      recognizers: { recognizer: string; categories: Record<string, { recall: number | null }> }[];
    };
    const all = better.recognizers.find((r) => r.recognizer === 'all');
    if (all === undefined) throw new Error('no all report');
    all.categories['organization'] = { recall: 1 };
    await writeFile(baseline, JSON.stringify(better));
    err = '';
    expect(await main(['eval', '--gold', file, '--baseline', baseline], {})).toBe(1);
    expect(err).toContain('recall of organization fell from 1.000 to 0.000');
    expect(await main(['eval', '--gold', file, '--baseline', baseline, '--max-drop', '1'], {})).toBe(0);
  });

  it.each<[string, string[]]>([
    ['no gold file', ['eval']],
    ['unknown match mode', ['eval', '--gold', 'x', '--match', 'fuzzy']],
    ['unknown recognizer', ['eval', '--gold', 'x', '--detectors', 'rules,magic']],
    ['threshold out of range', ['eval', '--gold', 'x', '--fail-below', '2']],
    ['ner without PII_SHIELD_NER_URL', ['eval', '--gold', 'GOLD', '--detectors', 'ner']],
    ['eval flags on another command', ['serve', '--gold', 'x']],
  ])('exits 2: %s', async (_case, args) => {
    const argv = args.map((a) => (a === 'GOLD' ? join(dir, 'gold.jsonl') : a));
    await gold();

    expect(await main(argv, {})).toBe(2);
  });

  describe('--detectors ner (PII_SHIELD_NER_*)', () => {
    const TOKEN = 'n'.repeat(40);
    // A person no rule and no known value finds, next to an IBAN only the rules find.
    const NER_GOLD = line('n-1', `Der Vorgang betrifft ${MARK}, IBAN ${IBAN}.`, [
      [MARK, 'PERSON'],
      [IBAN, 'IBAN'],
    ]);
    let ner: MockNer | undefined;
    afterEach(async () => {
      await ner?.close();
      ner = undefined;
    });
    const recallOf = (json: string, recognizer: string, category: string): number | null => {
      const report = JSON.parse(json) as {
        recognizers: { recognizer: string; categories: Record<string, { recall: number | null }> }[];
      };

      return report.recognizers.find((r) => r.recognizer === recognizer)?.categories[category]?.recall ?? null;
    };

    it('measures the NER detector alone and inside "all", with the numbers of the service answer', async () => {
      ner = await mockNer((request) => findWords(request.body.text, { [MARK]: 'person' }));
      const env = { PII_SHIELD_NER_URL: ner.url, PII_SHIELD_NER_TOKEN: TOKEN };
      const file = await gold(NER_GOLD);

      expect(await main(['eval', '--gold', file, '--detectors', 'rules,ner,all', '--json'], env)).toBe(0);

      expect(recallOf(out, 'rules', 'person')).toBe(0);
      expect(recallOf(out, 'ner', 'person')).toBe(1);
      expect(recallOf(out, 'all', 'person')).toBe(1);
      expect(recallOf(out, 'ner', 'iban')).toBe(0); // the NER detector alone knows no IBAN
      expect(ner.requests.length).toBeGreaterThan(0);
      expect(ner.requests.every((r) => r.authorization === `Bearer ${TOKEN}`)).toBe(true);
    });

    it('the default recognizers include NER in "all" once the URL is set, and the output has no text or token', async () => {
      ner = await mockNer((request) => findWords(request.body.text, { [MARK]: 'person' }));
      const env = { PII_SHIELD_NER_URL: ner.url, PII_SHIELD_NER_TOKEN: TOKEN };

      expect(await main(['eval', '--gold', await gold(NER_GOLD), '--json', '--misses'], env)).toBe(0);

      expect(recallOf(out, 'all', 'person')).toBe(1);
      expect(out + err).not.toContain(MARK);
      expect(out + err).not.toContain(TOKEN);
      expect(out + err).not.toContain(ner.url);
    });

    it('without a URL, "ner" is an error that names the variables; "all" stays the system without NER', async () => {
      const file = await gold(NER_GOLD);

      expect(await main(['eval', '--gold', file, '--detectors', 'ner'], {})).toBe(2);
      expect(err).toContain('PII_SHIELD_NER_URL');
      expect(out).toBe('');

      err = '';
      expect(await main(['eval', '--gold', file, '--detectors', 'all', '--json'], {})).toBe(0);
      expect(recallOf(out, 'all', 'person')).toBe(0);
    });

    it('a URL without a token is a configuration error (exit 2), without the URL in the message', async () => {
      expect(
        await main(['eval', '--gold', await gold(NER_GOLD), '--detectors', 'ner'], {
          PII_SHIELD_NER_URL: 'http://ner.invalid:8089',
        }),
      ).toBe(2);
      expect(err).toContain('PII_SHIELD_NER_TOKEN');
      expect(err).not.toContain('ner.invalid');
    });

    it.each<[string, (request: NerRequest, response: ServerResponse) => 'handled']>([
      [
        'an HTTP error',
        (_r, res) => {
          res.statusCode = 500;
          res.end('{}');

          return 'handled';
        },
      ],
      [
        'an answer outside the contract',
        (_r, res) => {
          res.setHeader('content-type', 'application/json').end('{"not":"a list"}');

          return 'handled';
        },
      ],
    ])('fails closed on %s: exit 2, no report, no text', async (_case, reply) => {
      ner = await mockNer(reply);
      const env = { PII_SHIELD_NER_URL: ner.url, PII_SHIELD_NER_TOKEN: TOKEN };

      expect(await main(['eval', '--gold', await gold(NER_GOLD), '--detectors', 'rules,ner'], env)).toBe(2);

      expect(out).toBe('');
      expect(err).toContain('NER service');
      expect(err).toContain('No report was written');
      expect(err + out).not.toContain(MARK);
      expect(err).not.toContain(TOKEN);
    });

    it('fails closed when the service is not reachable', async () => {
      ner = await mockNer(() => []);
      const env = { PII_SHIELD_NER_URL: ner.url, PII_SHIELD_NER_TOKEN: TOKEN };
      await ner.close();
      ner = undefined;

      expect(await main(['eval', '--gold', await gold(NER_GOLD), '--detectors', 'ner'], env)).toBe(2);
      expect(out).toBe('');
      expect(err).toContain('could not be reached');
    });
  });

  it('an invalid gold file gives exit 2 and a message without its content', async () => {
    const file = await gold(`${GOLD}\n{"id": "${MARK}`);

    expect(await main(['eval', '--gold', file], {})).toBe(2);
    expect(err).toContain('line 3: not valid JSON');
    expect(err).not.toContain('Zzyzx');
    expect(await main(['eval', '--gold', join(dir, 'missing.jsonl')], {})).toBe(2);
  });
});

describe('fixtures/eval/gold.jsonl', () => {
  it('is a valid synthetic gold set of at least 40 letters in the six themes, with every type and known values', async () => {
    const content = await readFile(new URL('../fixtures/eval/gold.jsonl', import.meta.url), 'utf8');
    const docs = parseGold(content);

    expect(docs.length).toBeGreaterThanOrEqual(40);
    for (const theme of ['steuer', 'schule', 'bussgeld', 'versicherung', 'bank', 'at-behoerde']) {
      expect(docs.filter((d) => d.id.startsWith(`${theme}-`)).length).toBeGreaterThanOrEqual(5);
    }
    const categories = new Set(docs.flatMap((d) => d.spans.map((s) => categoryOf(s.type))));
    expect([...categories].sort()).toEqual(
      ['address', 'customer_number', 'file_number', 'iban', 'organization', 'other', 'person', 'tax_number'].sort(),
    );
    expect(docs.some((d) => d.knownValues.length > 0)).toBe(true);
  });

  it('the whole system finds every IBAN and tax number of the set', async () => {
    const docs = parseGold(await readFile(new URL('../fixtures/eval/gold.jsonl', import.meta.url), 'utf8'));
    const report = await runEval(docs, [recognizers().all], 'exact');

    expect(report.recognizers[0]?.categories.iban.recall).toBe(1);
    expect(report.recognizers[0]?.categories.tax_number.recall).toBe(1);
  });
});
