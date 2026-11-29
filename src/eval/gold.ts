import { isEntityType, type EntityType } from '../entity-type.js';

/** A marked span of the gold standard; offsets are UTF-16 indices, `end` exclusive. */
export interface GoldSpan {
  readonly start: number;
  readonly end: number;
  readonly type: string;
}

export interface GoldDocument {
  readonly id: string;
  readonly text: string;
  readonly spans: readonly GoldSpan[];
  readonly knownValues: readonly { readonly value: string; readonly type: EntityType }[];
}

/**
 * The gold file is invalid. The message names the line and the rule that failed and never quotes
 * anything from the file: the real gold set holds personal data.
 */
export class GoldFormatError extends Error {
  constructor(
    readonly line: number,
    reason: string,
  ) {
    super(`gold file, line ${String(line)}: ${reason}`);
    this.name = 'GoldFormatError';
  }
}

/** Ids and types end up in the report, so they may not carry free text. */
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const TYPE = /^[A-Z][A-Z0-9_]{0,31}$/;

/**
 * Parses a gold file: one JSON object per line, `{ id, text, spans: [{ start, end, type }], knownValues? }`.
 * Blank lines are skipped.
 *
 * @throws GoldFormatError without any content of the file in the message
 */
export function parseGold(content: string): GoldDocument[] {
  const documents: GoldDocument[] = [];
  const ids = new Set<string>();
  const lines = content.split('\n');
  for (const [index, raw] of lines.entries()) {
    const line = index + 1;
    if (raw.trim() === '') {
      continue;
    }
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new GoldFormatError(line, 'not valid JSON');
    }
    const document = toDocument(data, line);
    if (ids.has(document.id)) {
      throw new GoldFormatError(line, 'duplicate id');
    }
    ids.add(document.id);
    documents.push(document);
  }
  if (documents.length === 0) {
    throw new GoldFormatError(0, 'no documents');
  }

  return documents;
}

function toDocument(data: unknown, line: number): GoldDocument {
  if (!isRecord(data)) {
    throw new GoldFormatError(line, 'not an object');
  }
  const { id, text, spans, knownValues } = data;
  if (typeof id !== 'string' || !ID.test(id)) {
    throw new GoldFormatError(line, 'id must be 1-64 characters of A-Z a-z 0-9 _ . : -');
  }
  if (typeof text !== 'string') {
    throw new GoldFormatError(line, 'text must be a string');
  }
  if (!Array.isArray(spans)) {
    throw new GoldFormatError(line, 'spans must be a list');
  }
  const parsedSpans = (spans as unknown[]).map((span): GoldSpan => {
    if (
      !isRecord(span) ||
      !Number.isInteger(span['start']) ||
      !Number.isInteger(span['end']) ||
      typeof span['type'] !== 'string' ||
      !TYPE.test(span['type'])
    ) {
      throw new GoldFormatError(line, 'a span needs integer start and end and a type like PERSON');
    }
    const start = span['start'] as number;
    const end = span['end'] as number;
    if (start < 0 || end <= start || end > text.length) {
      throw new GoldFormatError(line, 'a span must satisfy 0 <= start < end <= text length');
    }

    return { start, end, type: span['type'] };
  });
  if (knownValues !== undefined && !Array.isArray(knownValues)) {
    throw new GoldFormatError(line, 'knownValues must be a list');
  }
  const known = ((knownValues ?? []) as unknown[]).map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry['value'] !== 'string' ||
      typeof entry['type'] !== 'string' ||
      !isEntityType(entry['type'])
    ) {
      throw new GoldFormatError(line, 'a known value needs a value and a built-in type');
    }

    return { value: entry['value'], type: entry['type'] };
  });

  return { id, text, spans: parsedSpans, knownValues: known };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
