// The user's own avatar in the chat: a placeholder by default, or a picture they pick in settings.
// Display state only, kept in this browser.
const key = 'you-avatar';

export function applyAvatar() {
  let url = null;
  try { url = localStorage.getItem(key); } catch { /* Storage unavailable: the placeholder stays. */ }
  const root = document.documentElement;
  root.classList.toggle('you-avatar', !!url);
  if (url) root.style.setProperty('--you-avatar', `url("${url}")`);
  else root.style.removeProperty('--you-avatar');
}

/** Crops the picture to a centred square, keeps a small copy and shows it. */
export async function setAvatar(file) {
  const image = await createImageBitmap(file);
  const side = Math.min(image.width, image.height), size = 160;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
  image.close();
  localStorage.setItem(key, canvas.toDataURL('image/jpeg', .88));
  applyAvatar();
}

export function clearAvatar() { localStorage.removeItem(key); applyAvatar(); }
export const hasAvatar = () => { try { return !!localStorage.getItem(key); } catch { return false; } };
