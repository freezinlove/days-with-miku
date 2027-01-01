import { helpIcon } from './tooltips.js';

export function volumeRow(key, label, help) {
  return `<div class="rng volume-row">
    <div><label for="level-${key}">${label}</label>${help ? helpIcon(label + '说明', help) : ''}</div>
    <input type="range" min="0" max="100" id="level-${key}" data-level="${key}" ${key === 'volume' ? 'data-volume' : ''}>
    <span aria-hidden="true"></span>
  </div>`;
}

function display(control, value) {
  const percent = Math.round(value * 100);
  control.value = percent;
  control.style.setProperty('--progress', percent + '%');
  control.setAttribute('aria-valuetext', percent + '%');
  control.nextElementSibling.textContent = percent + '%';
  if (control.hasAttribute('data-volume')) {
    control.closest('section').querySelector('[data-room-muted]').hidden = percent !== 0;
  }
}

// Each slider owns its pending commit. A quick change to a second slider must
// not cancel the first one, even when the settings page is being replaced.
export function bindVolumes(root, sounds, { signal, preview } = {}) {
  for (const control of root.querySelectorAll('[data-level]')) {
    const key = control.dataset.level;
    display(control, sounds.volume(key));
    let timer, dirty = false;
    function commit() {
      clearTimeout(timer);
      if (!dirty) return;
      dirty = false;
      void sounds.saveVolume(key).catch(() => {
        // The user may have closed and reopened this page during the write.
        const current = document.getElementById(control.id);
        if (!current) return;
        display(current, sounds.volume(key));
        current.closest('section').querySelector('[data-volume-note]').textContent =
          current.labels[0].textContent + '未能保存，已恢复上次的音量。';
      });
    }
    control.oninput = () => {
      clearTimeout(timer);
      if (!dirty) root.querySelector('[data-volume-note]').textContent = '';
      dirty = true;
      sounds.setVolume(key, control.valueAsNumber / 100);
      display(control, sounds.volume(key));
    };
    control.onchange = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        commit();
        if (control.checkVisibility()) preview?.();
      }, 250);
    };
    signal?.addEventListener('abort', commit, {once:true});
  }
}
