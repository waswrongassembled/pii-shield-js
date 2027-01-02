const WEIGHTS = [7, 3, 1] as const;

/**
 * Check digit of a field of a machine-readable zone (ICAO Doc 9303): digits count as 0-9, letters A-Z
 * as 10-35 and the filler `<` as 0, weighted 7, 3, 1 in turn, sum modulo 10.
 */
export function mrzCheckDigit(field: string): number {
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    const char = field.charAt(i);
    const value = char === '<' ? 0 : parseInt(char, 36);
    sum += (Number.isNaN(value) ? 0 : value) * (WEIGHTS[i % 3] ?? 0);
  }

  return sum % 10;
}
