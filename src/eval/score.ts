import type { Entity } from '../entity.js';
import type { GoldSpan } from './gold.js';

/** The types the report is broken down by. */
export const CATEGORIES = [
  'person',
  'address',
  'iban',
  'tax_number',
  'file_number',
  'customer_number',
  'organization',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

export type MatchMode = 'exact' | 'overlap';

const BY_TYPE: Readonly<Record<string, Category>> = {
  PERSON: 'person',
  ADDRESS: 'address',
  IBAN: 'iban',
  TAX_NUMBER: 'tax_number',
  FILE_NUMBER: 'file_number',
  CUSTOMER_NUMBER: 'customer_number',
  ID_NUMBER: 'customer_number',
  ID_DOCUMENT: 'customer_number',
  ORGANIZATION: 'organization',
  ORG: 'organization',
  AUTHORITY: 'organization',
  COMPANY: 'organization',
};

/** The report category of a gold type or a detected type; everything not named is `other`. */
export function categoryOf(type: string): Category {
  return BY_TYPE[type] ?? 'other';
}

export interface Counts {
  /** Gold spans found. */
  tp: number;
  /** Gold spans not found ("missed"). */
  fn: number;
  /** Detected spans that match no gold span ("false alarms"). */
  fp: number;
  /** Gold spans a detected span of the same category overlaps without being identical. */
  partial: number;
}

export function emptyCounts(): Counts {
  return { tp: 0, fn: 0, fp: 0, partial: 0 };
}

export interface SpanRef {
  readonly category: Category;
  readonly start: number;
  readonly end: number;
}

export interface DocumentScore {
  readonly counts: Record<Category, Counts>;
  readonly missed: SpanRef[];
  readonly falseAlarms: SpanRef[];
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * Scores one document. A gold span counts as found when a detected span of the same category matches it:
 * with `exact` the same start and end; with `overlap` any shared character. With `exact`, a gold span that
 * is only overlapped is missed and counted as `partial` too; with `overlap` it is found and `partial`
 * says how many of the found ones were not identical. A detected span with no matching gold span is a
 * false alarm. Offsets only: no text is read.
 */
export function scoreDocument(gold: readonly GoldSpan[], detected: readonly Entity[], mode: MatchMode): DocumentScore {
  const goldRefs: SpanRef[] = gold.map((s) => ({ category: categoryOf(s.type), start: s.start, end: s.end }));
  const detectedRefs: SpanRef[] = detected.map((e) => ({
    category: categoryOf(e.label ?? e.type),
    start: e.offset,
    end: e.offset + e.value.length,
  }));
  const counts = Object.fromEntries(CATEGORIES.map((c) => [c, emptyCounts()])) as Record<Category, Counts>;
  const missed: SpanRef[] = [];
  const falseAlarms: SpanRef[] = [];
  const matches = (g: SpanRef, d: SpanRef): boolean =>
    g.category === d.category && (mode === 'exact' ? g.start === d.start && g.end === d.end : overlaps(g, d));

  for (const g of goldRefs) {
    const c = counts[g.category];
    const exact = detectedRefs.some((d) => d.category === g.category && d.start === g.start && d.end === g.end);
    const partial = !exact && detectedRefs.some((d) => d.category === g.category && overlaps(g, d));
    if (partial) {
      c.partial += 1;
    }
    if (exact || (mode === 'overlap' && partial)) {
      c.tp += 1;
    } else {
      c.fn += 1;
      missed.push(g);
    }
  }
  for (const d of detectedRefs) {
    if (!goldRefs.some((g) => matches(g, d))) {
      counts[d.category].fp += 1;
      falseAlarms.push(d);
    }
  }

  return { counts, missed, falseAlarms };
}
