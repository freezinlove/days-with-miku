// The CRT can be created after the first image finishes loading. Keep the
// selected bitmap available to both the initial snapshot and later updates.
export function musicArtwork(repaint, load = fetchCover) {
  const entries = new Map();
  let current;
  function remove(key) {
    entries.get(key)?.controller.abort();
    entries.delete(key);
  }
  function sync(source, folder, revision, track, queued) {
    const key = t => t?.cover ? JSON.stringify([folder, revision, t.file]) : undefined;
    current = key(track);
    const wanted = [track, ...queued].filter(t => t?.cover);
    const keep = new Set(wanted.map(key));
    for (const [id, entry] of entries) {
      if (!entry.image && !keep.has(id)) remove(id);
    }
    for (const t of wanted) {
      const id = key(t);
      const cached = entries.get(id);
      if (cached) {
        entries.delete(id);
        entries.set(id, cached);
        continue;
      }
      const entry = {source, controller:new AbortController()};
      entries.set(id, entry);
      const path = '/' + source + '/cover/' + encodeURIComponent(t.file);
      void load(path, entry.controller.signal).then(image => {
        if (!image || entries.get(id) !== entry) return;
        entry.image = image;
        if (id === current) repaint();
      }).catch(() => {}); // Keep the built-in sleeve on decode or network failure.
    }
    while (entries.size > 6) remove(entries.keys().next().value);
  }
  return {
    sync,
    get image() { return entries.get(current)?.image; },
    clear(source) {
      for (const [key, entry] of entries) if (!source || source === entry.source) remove(key);
    },
  };
}

async function fetchCover(path, signal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let blob;
    try {
      const response = await fetch(path, {
        priority:'low', signal:AbortSignal.any([signal, AbortSignal.timeout(16000)]),
      });
      if (response.ok) blob = await response.blob();
      else {
        await response.body?.cancel();
        if (response.status < 500) return;
      }
    } catch {
      if (signal.aborted) return;
    }
    if (signal.aborted) return;
    if (blob) return createImageBitmap(blob, {resizeWidth:320, resizeHeight:320});
    if (!attempt) await new Promise(resolve => setTimeout(resolve, 500));
    if (signal.aborted) return;
  }
}
