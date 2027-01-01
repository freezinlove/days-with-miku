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

export function bindVolumes(root, sounds, { signal, preview } = {}) {
  for (const control of root.querySelectorAll('[data-level]')) {
    const key = control.dataset.level;
    display(control, sounds.volume(key));
    let before, adjusting = false;
    function commit(listen = false) {
      adjusting = false;
      const changed = before !== undefined && before !== sounds.volume(key);
      before = undefined;
      if (!changed) return;
      if (listen) preview?.();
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
      if (before === undefined) {
        before = sounds.volume(key);
        root.querySelector('[data-volume-note]').textContent = '';
      }
      sounds.setVolume(key, control.valueAsNumber / 100);
      display(control, sounds.volume(key));
    };
    // Native change fires once on pointer release but on every repeated key.
    // Commit a held key on release, before a new drag can cancel the write.
    control.onkeydown = event => {
      if (event.key === 'Enter') event.preventDefault(); // Never submit the timer form.
      if (/^(Arrow|Home|End|Page)/.test(event.key)) adjusting = true;
    };
    control.onkeyup = () => { if (adjusting) commit(true); };
    control.onchange = () => { if (!adjusting) commit(true); };
    control.onblur = control.onpointerdown = () => commit();
    signal?.addEventListener('abort', () => commit(), {once:true});
  }
}
