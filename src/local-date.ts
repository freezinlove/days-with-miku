export function localDay(at: number) {
  const date = new Date(at);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(value => String(value).padStart(2, '0')).join('-');
}

// Calendar days end at local midnight, including on daylight-saving changes.
export function forEachLocalDay(start: number, end: number, add: (day: string, ms: number) => void) {
  while (start < end) {
    const stop = Math.min(new Date(start).setHours(24, 0, 0, 0), end);
    add(localDay(start), stop - start);
    start = stop;
  }
}
