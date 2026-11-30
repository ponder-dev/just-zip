// Generates build/icon.svg.
//
// Three things macOS cares about, and one this family cares about:
//
//   1. Size. An app icon is drawn at about 824x824 inside a 1024x1024 canvas.
//      Filling the whole canvas makes it look oversized in the Dock.
//   2. Shape. The corners are a superellipse of exponent 5, not a circular
//      arc. A rounded rect reads as subtly wrong beside real Mac icons and
//      nobody can say why.
//   3. It has to survive 16 pixels. At 16 the canvas is divided by 64, so a
//      shape narrower than about 64 units here is less than one pixel there.
//      Every number below was chosen against that division rather than
//      against what looked balanced at 1024.
//   4. It has to belong to the family. An object with weight, in more than one
//      color, with one warm accent for the eye to land on, on the house
//      gradient. Just JPEG is a white photo card with a yellow sun, Just Cut a
//      dark clapperboard with a yellow row, Just Fits a silver press over a
//      yellow block.
//
// The subject is a box with the zip done up: a lid, a base narrower than the
// lid so it overhangs, a dark zip running along the join between them, a metal
// slider on the zip and its pull hanging down the front, and a warm label.
//
// What it deliberately is not is a zip pull on its own, floating. That is a
// pictogram, it is what every other archive utility uses, and a flat symbol on
// this tile reads as a system glyph that wandered in. A box is an object you
// could pick up, and it says what the app does: things go in it, it closes, it
// gets sent somewhere.
//
// It is also, deliberately, not one rounded rectangle with a dark band across
// it. That was the first version and it was wrong in the way the tool sheet
// warns about: a pale landscape card with a dark horizontal stripe two fifths
// of the way down is a bank card, unmistakably, and once seen it cannot be
// unseen. The lid and the overhang are what fix it. They cost nothing at 16
// pixels, where the whole object is three marks anyway, and at 128 and above
// they are the difference between a box and somebody's debit card.
//
// At 16 pixels it reduces to a pale block with a dark line across it, a metal
// nub at the right of that line, and a yellow square below left. Four marks,
// all of them at least a pixel, none of them borrowed.
//
//   node scripts/make-icon.mjs && electron scripts/icons.cjs && ./scripts/make-icns.sh

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CANVAS = 1024;
const ART = 824;
const N = 5;

/*
 * The house gradient, shared with the PonderDev mark and with every other tool
 * icon. It is the one thing that makes a row of these read as a set rather
 * than as four apps that happen to be purple, so it is copied character for
 * character from the tool sheet and is not to be nudged.
 */
const GRADIENT = { from: '#6d8bff', to: '#8a5cf6' };

/*
 * The box, in two parts.
 *
 * The lid is wider than the base, so it overhangs, and the overhang is the
 * whole reason there are two rectangles here rather than one. One rectangle
 * with a stripe across it is a bank card. Two, with a step between them, is a
 * box with a lid on, and nothing else.
 *
 * 536 wide inside an 824 tile is 65 percent, between Just JPEG's card at about
 * 60 and Just Fits' press at about 68. An earlier pass was 560, and rendered
 * at 16 beside the other three the blue margin had closed up at the sides: the
 * object ran to the tile's corners and the silhouette went with it.
 */
const LID = { x: 244, y: 288, w: 536, h: 156, r: 44 };
const BASE = { x: 272, y: 500, w: 480, h: 236, r: 44 };

/*
 * The zip, done up, lying along the join.
 *
 * 84 tall, so it is a pixel and a third at 16. An early pass had it at 40,
 * which is two thirds of a pixel: it rendered as a grey smudge at some sizes
 * and vanished at others, which is the exact failure the note at the top of
 * this file is about.
 *
 * It is drawn last of the three, over both the lid and the base, so it hides
 * the joins and the box needs no outline anywhere.
 */
const ZIP = { x: 244, y: 432, w: 536, h: 84, r: 18 };

/*
 * The slider and its pull, which are the part that says zip rather than box.
 *
 * Two materials, and that is the whole point of them. An early pass had both
 * in steel, and at 16 pixels the pull hung off the zip onto the pale base and
 * disappeared into it: silver on near-white is no contrast at all, and what
 * was left was a grey smudge at the right hand end of the bar.
 *
 * So the slider is metal, where it sits on the dark zip and reads bright
 * against it, and the pull is dark, where it hangs on the pale base and reads
 * against that. Each part is on the background it can be seen on, which is
 * also what the object actually looks like.
 *
 * The slider clears the zip by six either side rather than standing 20 proud
 * of it. Standing proud put pale metal on the pale body above the zip, and at
 * 32 pixels the join between the two read as a fold in the corner of the box.
 * Six is enough to give the metal an edge at 512 and too little to be a shape
 * of its own anywhere smaller.
 */
const SLIDER = { x: 640, y: 426, w: 108, h: 96, r: 26 };
const PULL = { x: 656, y: 524, w: 76, h: 140, r: 26 };

/*
 * The warm accent, which every icon in this family carries so the eye has
 * somewhere to land. A shipping label on the front of the box.
 */
const LABEL = { x: 304, y: 574, w: 228, h: 84, r: 26 };

/*
 * The lit top edge, on the metal rather than on the case.
 *
 * The tool sheet asks for #ffffff at about 18 percent, and it goes where it
 * does work: on a body that is already near white it is invisible, and on the
 * slider it is the difference between a piece of metal and a grey sticker.
 */
const LIT = { color: '#ffffff', opacity: 0.75 };

/*
 * The shadow. Just Fits has none and Just Cut has a tight one, and this needs
 * the tight one for the same reason Just Cut does: a pale object laid flat on
 * the blue with no shadow reads as a decal printed on the tile.
 *
 * Kept much smaller than it wants to be. At any real blur the shadow is wider
 * than the blue margin at 16 pixels, so it fills the gap between the object
 * and the tile edge and costs the silhouette exactly the definition that
 * margin was bought to give it.
 */
const SHADOW = { dy: 14, blur: 16, color: '#140d38', opacity: 0.28 };

/** Superellipse |x/a|^n + |y/b|^n = 1, sampled densely enough to look smooth. */
function squirclePath(cx, cy, radius, exponent, steps = 720) {
  const points = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * 2 * Math.PI;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const x = cx + radius * Math.sign(cos) * Math.abs(cos) ** (2 / exponent);
    const y = cy + radius * Math.sign(sin) * Math.abs(sin) ** (2 / exponent);
    points.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return `M${points.join('L')}Z`;
}

const rect = (r, fill, extra = '') =>
  `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${r.r}" fill="${fill}"${extra}/>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${GRADIENT.from}"/>
      <stop offset="1" stop-color="${GRADIENT.to}"/>
    </linearGradient>
    <!-- Four materials, so the picture has parts rather than a silhouette: the
         pale case, the dark seam it closes on, the silver slider that runs
         along it, and the warm label on the front. The steel, slate and block
         gradients are the family's, unchanged from Just Fits. -->
    <!-- Two papers, not one. The lid catches the light and the base sits in
         its shadow, which is what makes the overhang read as an overhang
         rather than as a wider rectangle drawn behind a narrower one. -->
    <linearGradient id="paper" x1="0" y1="0" x2="0.25" y2="1">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#e8ebf2"/>
    </linearGradient>
    <linearGradient id="paperShaded" x1="0" y1="0" x2="0.25" y2="1">
      <stop offset="0" stop-color="#eff2f7"/>
      <stop offset="1" stop-color="#d2d8e4"/>
    </linearGradient>
    <linearGradient id="slate" x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0" stop-color="#3a3a47"/>
      <stop offset="1" stop-color="#1b1b24"/>
    </linearGradient>
    <linearGradient id="steel" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="#f2f4f8"/>
      <stop offset="0.55" stop-color="#c8cdd8"/>
      <stop offset="1" stop-color="#9aa2b4"/>
    </linearGradient>
    <linearGradient id="block" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0" stop-color="#ffd166"/>
      <stop offset="1" stop-color="#f0a93c"/>
    </linearGradient>
    <filter id="drop" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="${SHADOW.dy}" stdDeviation="${SHADOW.blur}" flood-color="${SHADOW.color}" flood-opacity="${SHADOW.opacity}"/>
    </filter>
  </defs>

  <path d="${squirclePath(CANVAS / 2, CANVAS / 2, ART / 2, N)}" fill="url(#bg)"/>

  <g filter="url(#drop)">
    <!-- Lid, then base, then the zip over the join between them. -->
    ${rect(LID, 'url(#paper)')}
    ${rect(BASE, 'url(#paperShaded)')}
    ${rect(ZIP, 'url(#slate)')}

    <!-- The slider sits on the zip and the pull hangs down the front of the
         base. The pull is drawn first, so the slider's lit edge is not cut. -->
    ${rect(PULL, 'url(#slate)')}
    ${rect(SLIDER, 'url(#steel)')}
    <rect x="${SLIDER.x}" y="${SLIDER.y}" width="${SLIDER.w}" height="22" rx="11" fill="${LIT.color}" fill-opacity="${LIT.opacity}"/>

    ${rect(LABEL, 'url(#block)')}
  </g>
</svg>
`;

await fs.mkdir(path.join(root, 'build'), { recursive: true });
await fs.writeFile(path.join(root, 'build/icon.svg'), svg);
console.log('build/icon.svg written');
