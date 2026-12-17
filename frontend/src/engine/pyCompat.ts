/**
 * Small compatibility helpers so the TypeScript port reproduces the Python
 * backend's observable behaviour exactly (rounding mode, string formatting,
 * title-casing) rather than JavaScript's defaults.
 */

/**
 * Python's round(): round-half-to-even applied to the exact binary double
 * value. e.g. round(82.5) === 82 and round(2.675, 2) === 2.67 in Python
 * (2.675 is stored slightly below the tie), whereas Math.round would give
 * 83 / 2.68 and naive scaling (2.675 * 100 === 267.5) also loses the tie.
 * Implemented exactly with BigInt decomposition of the double.
 */
export function pyRound(value: number, digits = 0): number {
  if (!Number.isFinite(value) || value === 0) return value;
  const sign = value < 0 ? -1 : 1;

  // Decompose |value| = mantissa * 2^exponent exactly.
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(value));
  const bits = view.getBigUint64(0);
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  let mantissa: bigint;
  let exponent: number;
  if (expBits === 0) {
    mantissa = frac;
    exponent = -1074;
  } else {
    mantissa = frac | (1n << 52n);
    exponent = expBits - 1075;
  }

  // scaled = |value| * 10^digits as an exact rational numerator/denominator.
  let numerator = mantissa * 10n ** BigInt(digits);
  let denominator = 1n;
  if (exponent >= 0) {
    numerator <<= BigInt(exponent);
  } else {
    denominator <<= BigInt(-exponent);
  }

  let quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const twiceRemainder = remainder * 2n;
  if (twiceRemainder > denominator || (twiceRemainder === denominator && quotient % 2n === 1n)) {
    quotient += 1n;
  }
  return (sign * Number(quotient)) / 10 ** digits;
}

/** Python str.title(): capitalise after any non-letter, lower-case the rest. */
export function pyTitle(text: string): string {
  let out = '';
  let prevIsLetter = false;
  for (const ch of text) {
    const isLetter = /\p{L}/u.test(ch);
    if (isLetter) {
      out += prevIsLetter ? ch.toLowerCase() : ch.toUpperCase();
    } else {
      out += ch;
    }
    prevIsLetter = isLetter;
  }
  return out;
}

/** Python str.capitalize(): first character upper, everything else lower. */
export function pyCapitalize(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
}

/**
 * Python str(float) for the magnitudes this engine produces:
 * 30.0 -> "30.0", 6.0 -> "6.0", 22.5 -> "22.5".
 * (JavaScript String(30.0) would give "30".)
 */
export function pyFloat(value: number): string {
  if (Number.isInteger(value)) return `${value}.0`;
  return String(value);
}

/** Equivalent of Python re.escape() for building RegExp sources. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Python str.split() with no arguments: split on runs of whitespace. */
export function pySplitWords(text: string): string[] {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

/** Python str.splitlines(): also breaks on \v, \f, \x85, \u2028, \u2029 etc. */
export function pySplitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);
  // A trailing line break does not produce a final empty line in Python.
  if (lines.length > 0 && lines[lines.length - 1] === '' && /[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]$/.test(text)) {
    lines.pop();
  }
  return lines;
}

/** Python str.lstrip(chars): strip any of the given characters. */
export function pyLstripChars(text: string, chars: string): string {
  let i = 0;
  while (i < text.length && chars.includes(text[i])) i += 1;
  return text.slice(i);
}

/** First 8 chars of a UUID, mirroring Python str(uuid.uuid4())[:8]. */
export function shortId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID().slice(0, 8);
  }
  return Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
}

/** Count non-overlapping matches, mirroring len(re.findall(...)). */
export function countMatches(pattern: RegExp, text: string): number {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const matches = text.match(new RegExp(pattern.source, flags));
  return matches ? matches.length : 0;
}
