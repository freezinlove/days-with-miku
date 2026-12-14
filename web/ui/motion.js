// Animate only on user navigation or first reveal. Live renders keep their position.
let defaults;
export function animate(element, frames, duration, easing) {
  if (!element || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (!defaults) {
    const tokens = getComputedStyle(document.documentElement);
    defaults = {
      duration: parseFloat(tokens.getPropertyValue('--duration-normal')),
      easing: tokens.getPropertyValue('--ease-out').trim(),
    };
  }
  return element.animate(frames, { duration: duration ?? defaults.duration, easing: easing ?? defaults.easing });
}

export function turnPage(element, direction) {
  if (!direction || !element) return;
  animate(element, [{ opacity: .58, translate: direction * .65 + 'rem 0' }, { opacity: 1, translate: '0 0' }]);
}
