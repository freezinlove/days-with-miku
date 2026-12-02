export function modelLimit(input: unknown): number | undefined {
  if (input === undefined || input === '' || typeof input === 'string' && !input.trim()) return;
  const match = String(input).trim().match(/^(\d+)(?:\.(\d+))?([km])?$/i);
  if (!match || match[2] && !match[3]) throw Error('请输入整数或使用 K、M，例如 128K 或 1.5M');
  const places = match[3]?.toLowerCase() === 'k' ? 3 : match[3] ? 6 : 0;
  const fraction = (match[2] ?? '').replace(/0+$/, '');
  if (fraction.length > places) throw Error('换算结果须为正整数');
  const value = Number(match[1] + fraction.padEnd(places, '0'));
  if (!Number.isSafeInteger(value) || value <= 0) throw Error('换算结果须为正整数');
  return value;
}
