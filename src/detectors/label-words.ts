import type { Entity } from '../entity.js';

/** Detectors that guess from context; findings of fixed form (and known values) are never touched. */
const GUESSING = new Set(['ner', 'model', 'salutation_inline', 'salutation_block', 'postal_address']);

/**
 * Field labels and role words of German forms and letters, lower case. Deliberately without words that are
 * common surnames (Richter, Bauer, Kaufmann, ...).
 */
const LABELS: ReadonlySet<string> = new Set(
  [
    'name vorname nachname familienname zuname geburtsname titel anrede unterschrift',
    'anschrift adresse wohnadresse wohnanschrift postanschrift rechnungsadresse lieferadresse',
    'straße strasse hausnummer hausnr nr plz postleitzahl ort wohnort stadt land staat',
    'datum geburtsdatum geburtsort telefon telefonnummer mobil email mail e fax',
    'empfänger empfängerin absender absenderin zahlungsempfänger zahlungspflichtiger zahlungspflichtige',
    'antragsteller antragstellerin antragstellers versicherungsnehmer versicherungsnehmerin versicherte',
    'versicherter kunde kundin kontoinhaber kontoinhaberin auftraggeber auftraggeberin auftragnehmer',
    'mieter mieterin vermieter vermieterin käufer käuferin verkäufer verkäuferin patient patientin',
    'dienstgeber dienstnehmer arbeitgeber arbeitnehmer arbeitgeberin arbeitnehmerin',
    'herr herrn frau familie und oder der die des in innen bzw',
  ]
    .join(' ')
    .split(' '),
);

/** A label in front of its value on the same line: "Name: ...". */
const LEADING_LABEL = /^([^:\n]*):/u;

function isOnlyLabels(text: string): boolean {
  if (/\p{N}/u.test(text)) {
    return false;
  }

  return (text.match(/\p{L}+/gu) ?? []).every((word) => LABELS.has(word.toLowerCase()));
}

/**
 * Removes labels from guessed findings: a finding that is only labels, role words or blank form lines is
 * dropped; labels before ("Name:") or on their own line around a value are cut off.
 */
export function withoutLabelWords(entities: readonly Entity[]): Entity[] {
  return entities.flatMap((entity) => {
    if (!GUESSING.has(entity.detector)) {
      return [entity];
    }
    let start = 0;
    let end = entity.value.length;
    for (let match; (match = LEADING_LABEL.exec(entity.value.slice(start, end))) !== null;) {
      if (!isOnlyLabels(match[1] ?? '')) {
        break;
      }
      start += match[0].length;
    }
    const lines = entity.value.slice(start, end).split('\n');
    while (lines.length > 0 && isOnlyLabels(lines[0] ?? '')) {
      start += (lines.shift() ?? '').length + 1;
    }
    while (lines.length > 0 && isOnlyLabels(lines.at(-1) ?? '')) {
      end -= (lines.pop() ?? '').length + 1;
    }
    if (lines.length === 0) {
      return [];
    }
    const raw = entity.value.slice(start, end);
    const value = raw.trim();

    return value === entity.value
      ? [entity]
      : [{ ...entity, value, offset: entity.offset + start + raw.indexOf(value) }];
  });
}
