const url = new URL('../../scene/voice/manifest.json', import.meta.url);
async function resource(path) {
  const response = await fetch(new URL(path, url));
  if (!response.ok) throw Error('无法载入语音资产 ' + path);
  return response;
}
const json = async path => (await resource(path)).json();

// Only the mouth geometry affects shader compilation. Audio stays on demand.
export async function loadVoiceMetadata() {
  const manifest = await json(url);
  const supplement = await json(manifest.mouthSupplement);
  if (supplement.performer !== manifest.performerSha256) throw Error('语音口型与清单版本不一致');
  return {manifest, supplement};
}

// Preparing a take never schedules audio or changes the performer's action.
export async function createVoicePack(stage, output, duckVoice, metadata) {
  const context = output.context;
  const {manifest, supplement} = metadata ?? await loadVoiceMetadata();
  const audioRoot = new URL(manifest.audioRoot, url);
  const layer = stage.prepareVoiceLayer(supplement);
  const events = new Map(manifest.events.map(event => [event.key, event]));
  const loading = new Map(), ready = new Map();
  let source, heard, finish, scheduledAt;

  async function load(take) {
    const [clip, buffer] = await Promise.all([
      json(take.clip),
      resource(new URL(take.audio, audioRoot)).then(r => r.arrayBuffer()).then(b => context.decodeAudioData(b)),
    ]);
    if (clip.voice.file !== take.audio || clip.voice.startFrame !== take.startFrame ||
        clip.frames !== take.frames || clip.fps !== manifest.fps) throw Error('语音和动画不对应 ' + take.id);
    ready.set(take.id, {clip, buffer});
  }
  function preload(key) {
    const event = events.get(key);
    if (!event) throw Error('未知语音情景 ' + key);
    if (!loading.has(key)) {
      loading.set(key, Promise.all(event.takes.map(load)).catch(error => {
        loading.delete(key);
        throw error;
      }));
    }
    return loading.get(key);
  }
  function play(id, lateFrames = 0, onStart = undefined, onEnd = undefined) {
    const take = ready.get(id);
    if (!take || source || layer.active || context.state !== 'running') return false;
    const {clip, buffer} = take;
    const node = context.createBufferSource();
    node.buffer = buffer;
    // The director samples every 100 ms. Crossed cues keep their authored audio
    // start; use the pre-roll to catch up, never trim the beginning of a word.
    const requested = context.currentTime;
    const start = requested - Math.min(lateFrames, clip.voice.startFrame - 1) / clip.fps;
    const audioStart = start + (clip.voice.startFrame - 1) / clip.fps;
    try {
      if (!layer.play(clip, () => {
        heard?.();
        return context.currentTime - start;
      })) return false;
      node.onended = () => {
        node.disconnect();
        if (source === node) { heard?.(); finish?.(); duckVoice?.(false); source = undefined; }
        // Keep sampling the expression tail until the final neutral frame.
      };
      node.connect(output);
      node.start(audioStart);
      duckVoice?.(true);
      source = node;
      scheduledAt = audioStart;
      heard = () => {
        if (context.currentTime < audioStart) return;
        heard = undefined;
        // Count playback on the audio clock even when the output gain is zero.
        const end = audioStart + buffer.duration;
        onStart?.((end - requested) * 1000);
        finish = () => {
          finish = undefined;
          onEnd?.(Date.now() - Math.max(0, context.currentTime - end) * 1000);
        };
      };
      return true;
    } catch (error) {
      node.disconnect();
      layer.stop();
      console.warn('语音动画未能开始', id, error);
      return false;
    }
  }
  function stop() {
    heard?.();
    heard = undefined;
    finish?.();
    if (source) duckVoice?.(false);
    source?.stop();
    source = undefined;
    layer.stop();
  }
  function cancelBeforeStart() {
    // A draw may not have observed the first audio sample yet. Check the
    // audio clock before cancelling both the source and its expression.
    if (!heard || context.currentTime >= scheduledAt) return false;
    heard = undefined;
    stop();
    return true;
  }
  return {events, preload, play, stop, cancelBeforeStart, get active() { return !!source || layer.active; }};
}
