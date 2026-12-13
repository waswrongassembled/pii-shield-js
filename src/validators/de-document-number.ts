/** Letters used in the serial numbers of German identity cards and passports (no vowels, no B, D, Q, S). */
const NUMBER = /^[CFGHJKLMNPRTVWXYZ][0-9CFGHJKLMNPRTVWXYZ]{8}[0-9]$/;
const WEIGHTS = [7, 3, 1] as const;

/**
 * German identity card or passport number followed by its check digit (10 characters), as in the
 * machine-readable zone: values 0-9 for digits and 10-35 for A-Z, weighted 7, 3, 1, sum modulo 10.
 */
export function isValidDeDocumentNumber(candidate: string): boolean {
  if (!NUMBER.test(candidate)) {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += parseInt(candidate.charAt(i), 36) * (WEIGHTS[i % 3] ?? 0);
  }

  return sum % 10 === Number(candidate.charAt(9));
}
