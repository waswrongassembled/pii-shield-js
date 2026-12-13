import type { AsyncDetector, DetectOptions } from '../detector.js';
import type { Entity } from '../entity.js';

/** UTF-16 units per section. */
const SECTION = 20_000;
/** Read by both neighbours, so a value at a boundary is whole in one of them. */
const OVERLAP = 500;
/** How far back a section may end to end at a space. */
const SEARCH = 1_000;

/** The end of the section that starts at `start`: at a line break or space if there is one near the limit. */
function cut(text: string, limit: number, floor: number): number {
  const space = Math.max(text.lastIndexOf('\n', limit), text.lastIndexOf(' ', limit));
  if (space > floor) {
    return space;
  }
  const unit = text.charCodeAt(limit);

  return unit >= 0xdc00 && unit <= 0xdfff ? limit - 1 : limit; // never inside a surrogate pair
}

/**
 * Runs an async detector (a NER or model service with a time limit per call) over a long text section by
 * section, one after the other. Findings carry their place in the whole text; one that both neighbours of a
 * boundary report is kept once. Short texts go through unchanged. A failing section fails the whole call.
 */
export function inSections(detector: AsyncDetector): AsyncDetector {
  return {
    async: true,
    ...(detector.name === undefined ? {} : { name: detector.name }),
    async detect(text: string, options?: DetectOptions): Promise<readonly Entity[]> {
      if (text.length <= SECTION) {
        return detector.detect(text, options);
      }
      const found = new Map<string, Entity>();
      for (let start = 0; ;) {
        const last = start + SECTION >= text.length;
        const end = last ? text.length : cut(text, start + SECTION, start + SECTION - SEARCH);
        for (const entity of await detector.detect(text.slice(start, end), options)) {
          const offset = start + entity.offset;
          const key = `${entity.type}\0${entity.label ?? ''}\0${String(offset)}\0${String(entity.value.length)}`;
          found.set(key, { ...entity, offset });
        }
        if (last) {
          return [...found.values()].sort((a, b) => a.offset - b.offset);
        }
        start = cut(text, end - OVERLAP, end - OVERLAP - SEARCH);
      }
    },
  };
}
