// Double-quoted JSON strings use the same escapes as R for catalogue text.
// Never interpolate a field name, unit or URL as an R expression.
export function rString(value: string): string {
  return JSON.stringify(value);
}

export function rVector(values: readonly (string | number)[]): string {
  return 'c(' + values.map(v => typeof v === 'string' ? rString(v) : String(v)).join(', ') + ')';
}
