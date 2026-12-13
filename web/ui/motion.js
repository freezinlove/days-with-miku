// Animate only on user navigation or first reveal. Live renders keep their position.
export function animate(element, frames, duration = 150, easing = 'cubic-bezier(.2,.8,.25,1)') {
  if (!element || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  return element.animate(frames, { duration, easing });
}

export function turnPage(element, direction) {
  if (!direction || !element) return;
  animate(element, [{ opacity: .58, translate: direction * .65 + 'rem 0' }, { opacity: 1, translate: '0 0' }]);
}
