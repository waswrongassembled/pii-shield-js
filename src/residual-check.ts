import type { Detector } from './detector.js';
import { AtSvnrDetector } from './detectors/at-svnr.js';
import { BirthDateDetector } from './detectors/birth-date.js';
import { EmailDetector } from './detectors/email.js';
import { IbanDetector } from './detectors/iban.js';
import { IdDocumentDetector } from './detectors/id-document.js';
import { MrzDetector } from './detectors/mrz.js';
import { BirthDateNearDetector } from './detectors/birth-date-near.js';
import type { KnownValue } from './detectors/known-values.js';
import { PhoneDetector } from './detectors/phone.js';
import { TaxNumberDetector } from './detectors/tax-number.js';
import { typeName } from './entity.js';
import { EntityExtractor } from './entity-extractor.js';
import { isEntityType } from './entity-type.js';
import { replacePlaceholders } from './placeholder.js';

export interface ResidualCheckOptions {
  /** Values known to be personal data, see KnownValuesDetector. */
  knownValues?: Iterable<KnownValue>;
  /** Values that do not count (exact match); known values are exempt. */
  allowlist?: Iterable<string>;
  /** Like the detectors of the same name; default true, so it agrees with a default redaction. */
  keepAuthorityContacts?: boolean;
}

/** Where something is left: type and UTF-16 positions in the checked text. No value. */
export interface ResidualFinding {
  readonly type: string;
  readonly start: number;
  readonly end: number;
}

export interface ResidualCheckResult {
  readonly clean: boolean;
  readonly findings: readonly ResidualFinding[];
}

/** Stands in for a placeholder: no word character and no space, so nothing matches it or across it. */
const FILLER = '¦';

/**
 * A second look at a text that should no longer hold personal data, independent of name and address
 * recognition (no NER, no model, no learned types): only the deterministic patterns for IBAN, tax number,
 * SVNR, identity documents, birth date, phone and e-mail, plus known values. Placeholders do not count.
 */
export function checkResidual(text: string, options: ResidualCheckOptions = {}): ResidualCheckResult {
  const { knownValues, allowlist, keepAuthorityContacts = true } = options;
  const detectors: Detector[] = [
    new AtSvnrDetector(),
    new IbanDetector(),
    new TaxNumberDetector(),
    new EmailDetector({ keepAuthorityContacts }),
    new PhoneDetector({ keepAuthorityContacts }),
    new BirthDateDetector(),
    new BirthDateNearDetector(),
    new IdDocumentDetector(),
    new MrzDetector(),
  ];
  const extractor = new EntityExtractor({
    detectors,
    ...(knownValues === undefined ? {} : { knownValues }),
    ...(allowlist === undefined ? {} : { allowlist }),
  });
  const findings = extractor.extract(withoutPlaceholders(text)).map((e) => ({
    type: typeName(e),
    start: e.offset,
    end: e.offset + e.value.length,
  }));

  return { clean: findings.length === 0, findings };
}

/**
 * Blanks out placeholders, keeping all positions. Besides the canonical form, the tolerated spellings count
 * only for built-in types: other text in double brackets stays and is checked.
 */
function withoutPlaceholders(text: string): string {
  return replacePlaceholders(text, (canonical, original) => {
    const type = canonical.slice(1, canonical.lastIndexOf('_'));

    return canonical === original || isEntityType(type) ? FILLER.repeat(original.length) : original;
  });
}
