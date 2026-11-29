import { performance } from 'node:perf_hooks';

import type { AsyncDetector, Detector } from '../detector.js';
import { defaultDetectors, EntityExtractor } from '../entity-extractor.js';
import type { Entity } from '../entity.js';
import type { GoldDocument } from './gold.js';
import {
  CATEGORIES,
  type Category,
  type Counts,
  emptyCounts,
  type MatchMode,
  scoreDocument,
  type SpanRef,
} from './score.js';

/** What can be measured: one detector group, or the system as a whole. */
export interface Recognizer {
  readonly name: string;
  /** Entities of one gold document (offsets into its text). */
  extract(document: GoldDocument): Promise<readonly Entity[]>;
}

export const RECOGNIZER_NAMES = ['rules', 'known', 'ner', 'all'] as const;
export type RecognizerName = (typeof RECOGNIZER_NAMES)[number];

/**
 * The recognizers by name. `rules`: the default regex and checksum detectors. `known`: only the gold
 * line's knownValues. `all`: rules, known values and, if given, `extra` detectors (the NER detector), with
 * the extractor's overlap resolution and propagation, as the system runs. `ner` is the extra detectors alone.
 */
export function recognizers(extra: readonly (Detector | AsyncDetector)[] = []): Record<
  Exclude<RecognizerName, 'ner'>,
  Recognizer
> & {
  ner: Recognizer | null;
} {
  const run =
    (detectors: readonly (Detector | AsyncDetector)[], withKnown: boolean) => async (document: GoldDocument) =>
      new EntityExtractor({
        detectors,
        ...(withKnown ? { knownValues: document.knownValues } : {}),
      }).extractAsync(document.text);

  return {
    rules: { name: 'rules', extract: run(defaultDetectors(), false) },
    known: { name: 'known', extract: run([], true) },
    ner: extra.length === 0 ? null : { name: 'ner', extract: run(extra, false) },
    all: { name: 'all', extract: run([...defaultDetectors(), ...extra], true) },
  };
}

export interface CategoryResult extends Counts {
  /** Gold spans of the category. */
  support: number;
  /** tp / (tp + fn), or null without gold spans. */
  recall: number | null;
  /** tp / (tp + fp), or null without detected spans. */
  precision: number | null;
}

export interface RecognizerReport {
  recognizer: string;
  categories: Record<Category, CategoryResult>;
  total: CategoryResult;
  /** Milliseconds per 1,000 characters of input. */
  msPer1000Chars: number;
  /** Only ids, categories and offsets. */
  missed: { id: string; type: Category; start: number; end: number }[];
  falseAlarms: { id: string; type: Category; start: number; end: number }[];
}

export interface EvalReport {
  mode: MatchMode;
  documents: number;
  characters: number;
  goldSpans: number;
  recognizers: RecognizerReport[];
}

function result(counts: Counts): CategoryResult {
  const support = counts.tp + counts.fn;
  const detected = counts.tp + counts.fp;

  return {
    ...counts,
    support,
    recall: support === 0 ? null : counts.tp / support,
    precision: detected === 0 ? null : counts.tp / detected,
  };
}

/** Runs the recognizers over the gold documents. The report holds numbers, ids and offsets, never text. */
export async function runEval(
  documents: readonly GoldDocument[],
  selected: readonly Recognizer[],
  mode: MatchMode,
): Promise<EvalReport> {
  const characters = documents.reduce((sum, d) => sum + d.text.length, 0);
  const reports: RecognizerReport[] = [];
  for (const recognizer of selected) {
    const counts = Object.fromEntries(CATEGORIES.map((c) => [c, emptyCounts()])) as Record<Category, Counts>;
    const missed: RecognizerReport['missed'] = [];
    const falseAlarms: RecognizerReport['falseAlarms'] = [];
    let milliseconds = 0;
    for (const document of documents) {
      const started = performance.now();
      const detected = await recognizer.extract(document);
      milliseconds += performance.now() - started;
      const score = scoreDocument(document.spans, detected, mode);
      for (const category of CATEGORIES) {
        for (const key of ['tp', 'fn', 'fp', 'partial'] as const) {
          counts[category][key] += score.counts[category][key];
        }
      }
      const ref = (s: SpanRef) => ({ id: document.id, type: s.category, start: s.start, end: s.end });
      missed.push(...score.missed.map(ref));
      falseAlarms.push(...score.falseAlarms.map(ref));
    }
    const total = emptyCounts();
    for (const category of CATEGORIES) {
      for (const key of ['tp', 'fn', 'fp', 'partial'] as const) {
        total[key] += counts[category][key];
      }
    }
    reports.push({
      recognizer: recognizer.name,
      categories: Object.fromEntries(CATEGORIES.map((c) => [c, result(counts[c])])) as Record<Category, CategoryResult>,
      total: result(total),
      msPer1000Chars: characters === 0 ? 0 : (milliseconds / characters) * 1000,
      missed,
      falseAlarms,
    });
  }

  return {
    mode,
    documents: documents.length,
    characters,
    goldSpans: documents.reduce((sum, d) => sum + d.spans.length, 0),
    recognizers: reports,
  };
}

/** The lowest recall the gate looks at, as `[label, value]` pairs: the total and each category with gold spans. */
export function recalls(report: RecognizerReport): [string, number][] {
  const result: [string, number][] = [];
  if (report.total.recall !== null) {
    result.push(['total', report.total.recall]);
  }
  for (const category of CATEGORIES) {
    const recall = report.categories[category].recall;
    if (recall !== null) {
      result.push([category, recall]);
    }
  }

  return result;
}

const pct = (value: number | null): string => (value === null ? '   - ' : (value * 100).toFixed(1).padStart(5));

/** Plain table, numbers only. */
export function formatReport(report: EvalReport, options: { misses?: boolean } = {}): string {
  const lines = [
    `documents ${String(report.documents)}, characters ${String(report.characters)}, gold spans ${String(report.goldSpans)}, match ${report.mode}`,
  ];
  for (const r of report.recognizers) {
    lines.push(
      '',
      `${r.recognizer}  (${r.msPer1000Chars.toFixed(2)} ms per 1000 chars)`,
      'type             support   found  missed  false  partial  recall%  precision%',
    );
    const row = (label: string, c: CategoryResult) =>
      `${label.padEnd(16)} ${String(c.support).padStart(7)} ${String(c.tp).padStart(7)} ${String(c.fn).padStart(7)} ${String(c.fp).padStart(6)} ${String(c.partial).padStart(8)} ${pct(c.recall).padStart(8)} ${pct(c.precision).padStart(11)}`;
    for (const category of CATEGORIES) {
      lines.push(row(category, r.categories[category]));
    }
    lines.push(row('total', r.total));
    if (options.misses === true) {
      for (const m of r.missed) {
        lines.push(`missed      ${m.id} ${m.type} ${String(m.start)}-${String(m.end)}`);
      }
      for (const f of r.falseAlarms) {
        lines.push(`false alarm ${f.id} ${f.type} ${String(f.start)}-${String(f.end)}`);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}
