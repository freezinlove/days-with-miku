// Classic scripts also power the file:// versions without a build or a local server.
import './arcade.js';
import './leek-loop.js';
import './beat-wing.js';
import './echo-rush.js';
import './note-runner-worlds.js';
import './note-runner-music.js';
import './note-runner.js';
import { drawOverlay, clickKey } from './overlay.js';
import { noteFighter } from './note-fighter.js';

const artBase = new URL('./art/', import.meta.url);
const { games: registry, create } = globalThis.mikuArcade;
export const games = [...registry.values()].map(({id, name, help}) => ({
  id, name, help,
  create(random = Math.random, options = {}) {
    const round = create(id, { ...options, random, artBase });
    return {
      update: round.update, mode: round.mode, suspend: round.suspend, park: round.park, exitMenu: round.exitMenu,
      canExit: round.canExit, settleNow: round.settleNow,
      checkpoint: round.checkpoint, restoreCheckpoint: round.restoreCheckpoint, updateScores: round.updateScores,
      get done() { return round.done(); },
      get score() { return round.score(); },
      draw(ctx, width, height) {
        round.render();
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(round.screen, 0, 0, width, height);
        ctx.scale(width / 328, height / 212);
        drawOverlay(ctx, name, help, round.snapshot(false), round.item);
        ctx.restore();
      },
      click: (x, y) => clickKey(id, round.mode(), x, y),
      snapshot: round.snapshot,
      dispose: round.dispose,
    };
  },
}));
// The fifth game owns its title, controls and result screen.
games.push(noteFighter);
