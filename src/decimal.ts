/**
 * Exact decimal arithmetic for money. A JavaScript number is a binary float: 64.5 * 7 / 100 is 4.515 on paper and 4.514999... in memory, so rounding
 * it "to the cent" depends on noise. Here every amount, quantity, price and rate is read from the shortest decimal text of the number (the digits the
 * caller wrote), held as a scaled integer (BigInt), multiplied exactly, and rounded half up (half away from zero for negatives) once, to the cent,
 * at the points EN 16931 rounds: line net, VAT per category, totals.
 */
export interface Dec { v: bigint; s: number } // value = v / 10^s

const POW = (n: number): bigint => 10n ** BigInt(n);

/** The exact decimal a number was written as (1e-7 and 1.5e+21 included). Not finite numbers are the caller's problem (shape() refuses them). */
export function dec(n: number): Dec {
  const text = String(n);
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!m) return { v: 0n, s: 0 };
  const [, sign, whole, frac = "", exp = "0"] = m;
  let digits = BigInt(whole + frac);
  let scale = frac.length - Number(exp);
  if (scale < 0) { digits *= POW(-scale); scale = 0; }
  return { v: sign ? -digits : digits, s: scale };
}

/** v / d, rounded half away from zero. */
function divRound(v: bigint, d: bigint): bigint {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const q = (a * 2n + d) / (d * 2n);
  return neg ? -q : q;
}

/** The value in whole cents (an integer), rounded half up (half away from zero). */
export function cents(d: Dec): bigint {
  return d.s <= 2 ? d.v * POW(2 - d.s) : divRound(d.v, POW(d.s - 2));
}

export const mul = (a: Dec, b: Dec): Dec => ({ v: a.v * b.v, s: a.s + b.s });

/** Whole cents -> the number with two decimals (the double nearest to it, whose shortest text is that decimal). */
export const fromCents = (c: bigint): number => Number(c) / 100;

/** Cents of a x b, exactly rounded. */
export const centsOfProduct = (a: number, b: number): bigint => cents(mul(dec(a), dec(b)));

/** Cents of basisCents x rate / 100, rounded once. rate is a percent (7, 19, 5.5). */
export function vatCents(basis: bigint, rate: number): bigint {
  const r = dec(rate);
  return divRound(basis * r.v, 100n * POW(r.s));
}

/** Compare a declared amount with a computed number of cents, to the cent. */
export const sameCents = (declared: number, computed: bigint): boolean => cents(dec(declared)) === computed;

/** The decimal text of a number as it was written, trimmed, never an exponent form (1e-7 is "0.0000001"). Null when it has more than maxDecimals decimals. */
export function plain(n: number, maxDecimals = Infinity): string | null {
  const d = dec(n);
  if (d.s > maxDecimals) return null;
  const neg = d.v < 0n;
  const digits = (neg ? -d.v : d.v).toString().padStart(d.s + 1, "0");
  const whole = digits.slice(0, digits.length - d.s), frac = d.s ? digits.slice(digits.length - d.s) : "";
  return (neg ? "-" : "") + whole + (frac ? "." + frac : "");
}
