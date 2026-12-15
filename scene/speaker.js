// The desk speaker: the woofer cone swells on the beat and small notes drift out while music plays.
// One command, level(loud, beat) in 0..1; the scene does not know what is playing.
import * as T from 'three';

// Measured on the baked room, in room metres: woofer cone centre and radius, and where it faces.
// Re-measure if the speaker moves in the room file.
const center = new T.Vector3(-0.493, 0.759, 0.562), radius = 0.04;
const facing = new T.Vector3(0.92, 0, -0.39).normalize();
const speakerPart = '夜航 · 显示器、音响与机械键盘';

export const isSpeakerPart = part => part === speakerPart;

export function createSpeaker(scene) {
  const cone = { value: new T.Vector4(center.x, center.y, center.z, radius) };
  const push = { value: new T.Vector4(facing.x, facing.y, facing.z, 0) };
  const glyphs = ['♪', '♫', '♩', '♬'].map(glyph => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const g = canvas.getContext('2d');
    g.font = '52px "Segoe UI Symbol", "Noto Music", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 4;
    g.fillStyle = '#fff'; g.fillText(glyph, 32, 34);
    const texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.SRGBColorSpace;
    return texture;
  });
  const tints = [0x8ee8df, 0xffd9a0, 0xf5b7c8];
  const side = new T.Vector3().crossVectors(new T.Vector3(0, 1, 0), facing).normalize();
  const notes = Array.from({ length: 8 }, () => {
    const sprite = new T.Sprite(new T.SpriteMaterial({ transparent: true, depthWrite: false, opacity: 0 }));
    sprite.visible = false; sprite.renderOrder = 2;
    scene.add(sprite);
    return { sprite, age: 0, life: 0, drift: new T.Vector3(), sway: 0 };
  });
  let loud = 0, beat = 0, swell = 0, due = 0, next = 0;

  function spawn() {
    const note = notes.find(item => !item.sprite.visible);
    if (!note) return;
    const { sprite } = note;
    sprite.material.map = glyphs[next++ % glyphs.length];
    sprite.material.color.setHex(tints[Math.floor(Math.random() * tints.length)]);
    sprite.material.needsUpdate = true;
    sprite.position.copy(center).addScaledVector(facing, .02).addScaledVector(side, (Math.random() - .5) * .04);
    note.drift.copy(facing).multiplyScalar(.035).addScaledVector(side, (Math.random() - .5) * .03).add(new T.Vector3(0, .07 + Math.random() * .03, 0));
    note.sway = Math.random() * Math.PI * 2;
    note.age = 0; note.life = 2.2 + Math.random() * .8;
    sprite.visible = true;
  }

  return {
    /** Uniforms for the speaker's surface material. */
    material: { cone, push },
    /** Loudness and the beat right now, both 0..1. Zero when nothing plays. */
    level(nextLoud, nextBeat) { loud = nextLoud; beat = Math.max(beat, nextBeat); },
    tick(dt) {
      // The cone kicks with the beat and settles quickly.
      swell = Math.max(beat, swell - dt * 6);
      beat = 0;
      push.value.w = swell * .6;
      // Louder music lets more notes out: about one every 1.6 s at full level, none when quiet.
      if (loud > .08) {
        due += dt * loud / 1.6;
        if (due >= 1) { due = 0; spawn(); }
      } else due = 0;
      for (const note of notes) {
        if (!note.sprite.visible) continue;
        note.age += dt;
        const t = note.age / note.life;
        if (t >= 1) { note.sprite.visible = false; continue; }
        note.sprite.position.addScaledVector(note.drift, dt).addScaledVector(side, Math.sin(note.sway + note.age * 3) * .006 * dt);
        note.sprite.material.opacity = Math.min(1, t * 6) * (1 - t) * .9;
        note.sprite.scale.setScalar(.03 + t * .012);
      }
    },
  };
}
