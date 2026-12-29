// Keep the fighter and its texture atlas out of room startup and the other games.
const id = 'note-fighter';
const profiles = new Map();

function create(random = Math.random, options = {}) {
  const { companionId, storage, warn, output, volume, musicPlaying } = options;
  let game, draw, saved, disposed = false, state = 'loading';
  let best = options.bestScore, rival = options.herScore;
  const ready = (async () => {
    const { createController, fighterProgress } = await import('./note-fighter/controller.js');
    let audio;
    if (globalThis.document) {
      const [{ PianoView }, { createSound }, { compose }] = await Promise.all([
        import('./note-fighter/view.js'), import('./note-fighter/sound.js'), import('./note-fighter/panels.js')
      ]);
      const images = await PianoView.preload();
      if (disposed) return;
      const canvas = document.createElement('canvas');
      canvas.width = 328;
      canvas.height = 212;
      draw = compose(canvas, PianoView.renderer(canvas, images));
      audio = createSound({output, volume, musicPlaying});
    }
    if (disposed) return;
    let progress = profiles.get(companionId);
    if (!progress || !companionId || progress.storage !== storage) {
      progress = fighterProgress(companionId, storage, warn);
      if (companionId) profiles.set(companionId, Object.assign(progress,{storage}));
    }
    game = createController({...options, random, audio, progress, bestScore:best, herScore:rival});
    if (saved) { game.restoreCheckpoint(saved); saved = undefined; }
  })().catch(error => {
    if (disposed) return;
    game?.dispose();
    game = draw = undefined;
    state = 'error';
    console.error('音符战士载入失败',error);
  });
  const mode = () => game?.mode() ?? state;
  return {
    ready, mode,
    get done() { return game?.done() ?? false; },
    get score() { return game?.ui.run?.score ?? 0; },
    key: (code, down, stamp) => game?.key(code,down,stamp),
    click: (x,y) => game?.click(x,y),
    update(dt, input, now) { game?.update(dt,now); },
    updateScores(you, her) {
      best = you;
      rival = her;
      game?.updateScores(you,her);
    },
    draw(ctx, width, height) {
      if (game && draw) {
        if (game.ui.page === 'result' && !game.ui.run.practice) game.ui.pending = !!options.pending?.();
        return draw(game.ui,ctx,width,height);
      }
      ctx.save();
      ctx.fillStyle = '#161532';
      ctx.fillRect(0,0,width,height);
      ctx.fillStyle = state === 'error' ? '#ff95b1' : '#86ffde';
      ctx.textAlign = 'center';
      ctx.font = 'bold ' + Math.round(width/26) + 'px "Microsoft YaHei UI",sans-serif';
      ctx.fillText(state === 'error' ? '载入失败 · 按 Esc 返回' : '音符战士  ·  载入中…',width/2,height/2);
      ctx.restore();
    },
    suspend: () => game?.suspend(),
    back: () => game?.back() ?? false,
    canExit: () => game?.canExit() ?? false,
    exitMenu: open => game?.exitMenu(open),
    settleNow: () => game?.settleNow() ?? false,
    checkpoint: () => game?.checkpoint() ?? null,
    restoreCheckpoint(slot) {
      if (game) return game.restoreCheckpoint(slot);
      if (state !== 'loading') return false;
      // A damaged save is offered for explicit removal, never silently deleted.
      saved = slot;
      return true;
    },
    snapshot: detail => game?.snapshot(detail) ?? {id,mode:state,score:0},
    dispose() {
      disposed = true;
      game?.dispose();
      game = saved = draw = undefined;
    },
  };
}
export const noteFighter = {id, name:'音符战士', help:'W 跳跃 · J 挥葱 · H 招式表', create};
