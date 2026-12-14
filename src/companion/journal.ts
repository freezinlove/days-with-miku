// Use the same heading offsets for the desktop page, appending and the model's snapshot.
// A legacy hour (second capture) marks one entry, not the whole day.
export function journalSections(month: string) {
  return [...month.matchAll(/^##[ \t]+(?:写于[ \t]+)?(\d{4}-\d{2}-\d{2})(?:[ \t]+(\d{1,2})[ \t]*时)?[ \t]*\r?$/gm)];
}

export function journalEntry(text: string) {
  return text.split(/\r\n?|\n/).filter(line => line.trim()).join('\n');
}

export function journalDay(month: string, date: string) {
  const headers = journalSections(month);
  const sections: string[] = [];
  for (const [i, header] of headers.entries()) {
    if (header[1] !== date) continue;
    const text = month.slice(header.index + header[0].length,headers[i+1]?.index).trim();
    if (text) sections.push(header[2] ? journalEntry(text) : text);
  }
  return sections.join('\n\n');
}

const journalBudget = 4000;

// Markdown offsets are UTF-16. Count at most the last 2 * limit code units,
// enough to hold limit Unicode code points even when every one is an emoji.
function tailStart(text: string, limit: number) {
  if (text.length <= limit) return 0;
  const tail = Array.from(text.slice(-2 * limit)).slice(-limit).join('');
  return text.length - tail.length;
}

export function journalExcerpt(month: string, referencedDays: readonly string[] = []) {
  const starts = new Map<string, number>();
  for (const header of journalSections(month)) {
    const date = header[1]!;
    if (!starts.has(date)) starts.set(date, header.index);
  }
  const cut = tailStart(month, journalBudget);
  const kept = [...starts].filter(([, offset]) => offset >= cut);
  const completeDays = new Set(kept.map(([date]) => date));
  if (!cut) return { text:month, completeDays, shortened:false };
  if (kept.length) return { text:month.slice(kept[0]![1]), completeDays, shortened:true };

  // A comment's full background replaces the partial excerpt of an oversized day.
  const last = [...starts.keys()].at(-1);
  if (last && referencedDays.includes(last)) return { text:'', completeDays, shortened:true };
  const heading = last ? '## ' + last + '\n\n' : '';
  const body = last ? journalDay(month,last) : month.trim();
  let start = tailStart(body, journalBudget - heading.length);
  // Prefer whole entries, then whole paragraphs within an oversized last entry.
  if (start) {
    const line = body.indexOf('\n',start-1);
    if (line >= 0) start = line+1;
    for (const gap of body.matchAll(/\r?\n[ \t]*\r?\n/g)) {
      const next = gap.index + gap[0].length;
      if (next >= start) { start = next; break; }
    }
  }
  return { text:heading + body.slice(start), completeDays, shortened:true };
}
