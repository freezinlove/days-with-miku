export const noteLimits = { 'self.md': 1500, 'about-you.md': 1500 };
export const memoryUndoMs = 6000;

// Reviews can leave a long note. Allow the user to shorten it in stages.
export function aboutYouEdit(text: string, original: string) {
  const size = Array.from(text).length, limit = noteLimits['about-you.md'];
  return { size, limit, valid: size <= limit || size < Array.from(original).length };
}
