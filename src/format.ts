import { cents, dec, fromCents, plain } from "./decimal.js";

/** An amount with exactly two decimals, rounded half up to the cent; never an exponent form. Shared by the CII and UBL writers. */
export const amt = (n: number): string => {
  const text = fromCents(cents(dec(n))).toFixed(2);
  if (!/^-?\d+\.\d\d$/.test(text) || Math.abs(n) > 1e12) throw new Error(`Invalid invoice: ${n} cannot be written as an amount`); // never an exponent form
  return text;
};
/** Quantity and price exactly as given (trimmed, never an exponent form), so that a file always validates against what was declared. */
export const num = (n: number): string => {
  const t = plain(n, Infinity);
  if (t === null) throw new Error(`Invalid invoice: ${n} cannot be written as a number`);
  return t;
};

export function escapeXml(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
