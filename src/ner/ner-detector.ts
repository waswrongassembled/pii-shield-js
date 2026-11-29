import type { AsyncDetector, DetectOptions } from '../detector.js';
import { createEntity, type Entity } from '../entity.js';
import { EntityType } from '../entity-type.js';
import { DetectionError } from '../errors.js';
import { SPACE_CHARS } from '../internal/pcre.js';
import { type Chunk, chunkRanges } from '../model/chunks.js';

/** What a label of the NER service becomes: a built-in type, optionally with a label of its own (type `OTHER`). */
export type NerTarget = EntityType | { readonly type: EntityType; readonly label: string };

/** The labels sent to the service and what its answers become. */
export const NER_LABELS = Object.freeze({
  person: EntityType.Person,
  address: EntityType.Address,
  /** Organizations and authorities: type `OTHER` with the label `ORGANIZATION`. */
  organization: { type: EntityType.Other, label: 'ORGANIZATION' },
} as const satisfies Record<string, NerTarget>);

/** Default: names and addresses. Organization names stay readable (authorities are needed for action steps). */
export const DEFAULT_NER_LABELS: Readonly<Record<string, NerTarget>> = Object.freeze({
  person: NER_LABELS.person,
  address: NER_LABELS.address,
});

export interface NerDetectorOptions {
  /** Base URL of the NER service, e.g. `http://ner:8089`; `/v1/ner` is appended. Keep it on a trusted network. */
  url: string;
  /** Bearer token of the service. */
  token: string;
  /** Labels sent to the service (keys) and the types they become. Default: `person`, `address`. */
  labels?: Readonly<Record<string, NerTarget>>;
  /** Minimum score the service reports, 0 to 1. Default 0.5. */
  threshold?: number;
  /** Milliseconds one detect() call may take in total; then it fails with DETECTION_MODEL_UNREACHABLE. Default 30,000. */
  timeoutMs?: number;
  /** Code points per request, at least 100. Default 1,000 (the service's model reads about 300 tokens). */
  chunkSize?: number;
}

const NAME = 'ner';
const DEFAULT_THRESHOLD = 0.5;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_CHUNK_SIZE = 1_000;
const MIN_CHUNK_SIZE = 100;
/** Requests in flight at the same time. */
const CONCURRENCY = 4;
/** An answer larger than this is no answer. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
const LEADING_SPACE = new RegExp(`^[${SPACE_CHARS}]+`, 'u');
const EDGE_SPACE = new RegExp(`^[${SPACE_CHARS}]+|[${SPACE_CHARS}]+$`, 'gu');

interface Target {
  readonly type: EntityType;
  readonly label: string | undefined;
}

/**
 * A detector that asks a NER service (the GLiNER sidecar in `ner/`) for names, addresses and, if asked,
 * organizations: what the regexes cannot find without a salutation or a postcode line.
 *
 * Async, like the model detector: use it with `redactAsync()`, `redactToVault()`, `maskAsync()` or
 * `extractAsync()`. The service sees the **unredacted** text, so run it on your own infrastructure.
 *
 * - Long texts go out in overlapping chunks (four at a time). Findings are mapped back to offsets in
 *   the whole text; the same finding from two chunks is reported once.
 * - Fail closed: an unreachable service, a timeout, an HTTP error or an answer that does not fit the
 *   contract is a `DetectionError`, never an empty result.
 * - No text in errors: messages hold the error name or HTTP status only, there is no `cause`, and the URL and
 *   token are never part of a message.
 *
 * @throws TypeError (from the constructor) for an invalid URL, an empty token, an empty label set or an
 *   unknown type; the message never contains the URL or the token
 * @throws RangeError (from the constructor) for a threshold outside 0 to 1, or a timeout or chunk size that is too small
 */
export function nerDetector(options: NerDetectorOptions): AsyncDetector {
  const {
    url,
    token,
    labels = DEFAULT_NER_LABELS,
    threshold = DEFAULT_THRESHOLD,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    chunkSize = DEFAULT_CHUNK_SIZE,
  } = options;
  const endpoint = endpointOf(url);
  if (typeof token !== 'string' || token === '') {
    throw new TypeError('The NER service needs a bearer token.');
  }
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError('The NER threshold must be a number from 0 to 1.');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('The NER timeout must be a positive number of milliseconds.');
  }
  if (!Number.isInteger(chunkSize) || chunkSize < MIN_CHUNK_SIZE) {
    throw new RangeError(`The NER chunk size must be at least ${String(MIN_CHUNK_SIZE)} characters.`);
  }
  const targets = targetsOf(labels);
  const labelNames = [...targets.keys()];

  const ask = async (chunk: Chunk, signal: AbortSignal): Promise<Entity[]> => {
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: chunk.text, labels: labelNames, threshold }),
        signal,
        redirect: 'error',
      });
    } catch (e) {
      throw unreachable(errorName(e));
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw unreachable(`HTTP ${String(response.status)}`);
    }
    let body: string;
    try {
      body = await readLimited(response, signal);
    } catch (e) {
      if (e instanceof DetectionError) {
        throw e;
      }
      throw unreachable(errorName(e));
    }

    return entitiesOf(body, chunk, targets);
  };

  return {
    name: NAME,
    async: true,
    async detect(text: string, detectOptions: DetectOptions = {}): Promise<Entity[]> {
      const { signal: callerSignal } = detectOptions;
      callerSignal?.throwIfAborted();
      if (text.trim() === '') {
        return [];
      }
      const parts = chunkRanges(text, chunkSize);
      const signals = [callerSignal, AbortSignal.timeout(timeoutMs)];
      const outer = AbortSignal.any(signals.filter((s): s is AbortSignal => s !== undefined));
      const found = new Map<string, Entity>();
      for (let i = 0; i < parts.length; i += CONCURRENCY) {
        const batch = new AbortController();
        const signal = AbortSignal.any([outer, batch.signal]);
        let results: Entity[][];
        try {
          results = await Promise.all(parts.slice(i, i + CONCURRENCY).map((part) => ask(part, signal)));
        } catch (e) {
          batch.abort();
          if (callerSignal?.aborted === true) {
            throw callerSignal.reason;
          }
          throw e;
        }
        for (const entity of results.flat()) {
          const key = `${entity.type}\0${entity.label ?? ''}\0${String(entity.offset)}\0${String(entity.value.length)}`;
          const known = found.get(key);
          if (known === undefined || known.confidence < entity.confidence) {
            found.set(key, entity);
          }
        }
      }

      return [...found.values()].sort((a, b) => a.offset - b.offset || a.value.length - b.value.length);
    },
  };
}

function endpointOf(url: string): string {
  if (typeof url !== 'string' || !URL.canParse(url)) {
    throw new TypeError('The NER service URL must be an http:// or https:// URL.');
  }
  const parsed = new URL(url);
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    throw new TypeError('The NER service URL must be an http:// or https:// URL without credentials.');
  }
  parsed.search = '';
  parsed.hash = '';
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/v1/ner`;

  return parsed.toString();
}

function targetsOf(labels: Readonly<Record<string, NerTarget>>): Map<string, Target> {
  const targets = new Map<string, Target>();
  for (const [name, target] of Object.entries(labels)) {
    const type = typeof target === 'string' ? target : target.type;
    const label = typeof target === 'string' ? undefined : target.label;
    if (name.trim() === '' || !(Object.values(EntityType) as string[]).includes(type)) {
      throw new TypeError('NER labels must map a non-empty label to a built-in entity type.');
    }
    targets.set(name, { type, label });
  }
  if (targets.size === 0) {
    throw new TypeError('NER needs at least one label.');
  }

  return targets;
}

async function readLimited(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
  if (reader === undefined) {
    return '';
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    signal.throwIfAborted();
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.length;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      throw invalid('the answer is too large');
    }
    parts.push(value);
  }

  return new TextDecoder().decode(Buffer.concat(parts));
}

/** The entities of one answer; offsets of the service are code points in the chunk. */
function entitiesOf(body: string, chunk: Chunk, targets: ReadonlyMap<string, Target>): Entity[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw invalid('the answer is not JSON');
  }
  if (!Array.isArray(data)) {
    throw invalid('the answer is not a list');
  }
  const points = Array.from(chunk.text);
  const entities: Entity[] = [];
  for (const item of data as unknown[]) {
    if (typeof item !== 'object' || item === null) {
      throw invalid('an entry is not an object');
    }
    const { start, end, label, score } = item as Record<string, unknown>;
    const target = typeof label === 'string' ? targets.get(label) : undefined;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      typeof score !== 'number' ||
      !(score >= 0 && score <= 1) ||
      target === undefined
    ) {
      throw invalid('an entry does not fit the contract');
    }
    const from = start as number;
    const to = end as number;
    if (from < 0 || to <= from || to > points.length) {
      throw invalid('an entry points outside the text');
    }
    const raw = points.slice(from, to).join('');
    const trimmedStart = raw.length - raw.replace(LEADING_SPACE, '').length;
    const value = raw.replace(EDGE_SPACE, '');
    if (value === '') {
      continue;
    }
    entities.push(
      createEntity({
        type: target.type,
        value,
        offset: chunk.offset + points.slice(0, from).join('').length + trimmedStart,
        confidence: score,
        detector: NAME,
        label: target.label,
      }),
    );
  }

  return entities;
}

function errorName(e: unknown): string {
  return e instanceof Error ? e.name : 'error';
}

function unreachable(reason: string): DetectionError {
  return new DetectionError(`The NER service could not be reached (${reason}).`, 'DETECTION_MODEL_UNREACHABLE');
}

function invalid(reason: string): DetectionError {
  return new DetectionError(`The NER service gave an unusable answer (${reason}).`, 'DETECTION_INVALID_ANSWER');
}
