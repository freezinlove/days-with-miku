// The CRT's games, in menu order. Ids match ArcadeGame in src/protocol.ts.
import { beat } from './beat.js';
import { solder } from './solder.js';
import { tapeRun } from './tape-run.js';

export const games = [beat, solder, tapeRun];
