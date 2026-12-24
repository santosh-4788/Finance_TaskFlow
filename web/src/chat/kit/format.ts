/** API timestamps are UTC; some arrive without an offset (SQL datetime2), so treat those as UTC too. */
export function parseUtc(iso: string) {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`)
}
