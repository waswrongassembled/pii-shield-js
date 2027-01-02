import type { Detector } from '../detector.js';
import { createEntity, type Entity } from '../entity.js';
import { EntityType } from '../entity-type.js';
import { checkdate, WORD_START } from '../internal/pcre.js';

/** Birth labels of German forms and of the multilingual data pages of passports and identity cards. */
const KEYWORD = new RegExp(
  `${WORD_START}(?:Geburtsdatum|Geburtstag|geb\\.|geboren|Date of birth|Birth date|Date de naissance|Data di nascita|Fecha de nacimiento|DOB)(?![\\p{L}\\p{N}])`,
  'giu',
);
/** How far after the label the date may stand (other fields of a data page in between). */
const WINDOW = 80;
/** Further away, as in a table whose header row holds the label, a date of this year does not count. */
const TABLE_WINDOW = 200;
/** ASCII digits only, as PHP's checkdate() reads no other digits. */
/** Day, month, four-digit year; a dot may have spaces around it, as OCR sets them (`12 . 08 .1974`). */
const DATE = /(?<![0-9.])([0-9]{1,2})(?: ?\. ?| )([0-9]{1,2})(?: ?\. ?| )([0-9]{4})(?![0-9])/u;
/** Only invisible format characters (a BOM) between label and date: PHP does not count them as space. */
const ONLY_FORMAT = /^\p{Cf}+$/u;
/**
 * A placeholder (or the filler the residual check puts in its place) between label and date: the birth
 * date is already masked, and the date after it is another one (issue date, letter date).
 */
const MASKED = /[⟦¦]/u;
const EARLIEST_YEAR = 1900;

/**
 * Birth dates a little away from their label, as on identity documents ("Geburtstag/Date of birth/Date
 * de naissance (4)", other fields, then the date) and in tables. Takes only the first date within
 * {@link WINDOW} characters after a birth label (up to {@link TABLE_WINDOW} for a date before this
 * year), and only a possible date from 1900 on.
 *
 * Not in the PHP package (docs/DEVIATIONS.md): BirthDateDetector keeps PHP's rule (label right before
 * the date); this detector adds the wider one, and the extractor drops the double finding.
 */
export class BirthDateNearDetector implements Detector {
  readonly name = 'birth_date_near';

  detect(text: string): Entity[] {
    const entities: Entity[] = [];
    const thisYear = new Date().getFullYear();
    for (const label of text.matchAll(KEYWORD)) {
      const from = label.index + label[0].length;
      const date = DATE.exec(text.slice(from, from + TABLE_WINDOW));
      if (date === null) {
        continue;
      }
      const [value, day = '', month = '', year = ''] = date;
      const offset = from + date.index;
      const gap = text.slice(from, offset);
      if (ONLY_FORMAT.test(gap) || MASKED.test(gap)) {
        continue;
      }
      const y = Number(year);
      const latest = date.index > WINDOW ? thisYear - 1 : thisYear;
      if (!checkdate(Number(month), Number(day), y) || y < EARLIEST_YEAR || y > latest) {
        continue;
      }
      if (entities.some((e) => e.offset === offset)) {
        continue;
      }
      entities.push(
        createEntity({ type: EntityType.BirthDate, value, offset, confidence: 0.85, detector: 'birth_date_near' }),
      );
    }

    return entities;
  }
}
