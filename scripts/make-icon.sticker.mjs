/*
 * Just Zip's icon: a zipper.
 *
 * Round 1 drew an archive box with a lid, a label and a stack of documents
 * behind it, and it was rejected for being busy. It also read as a bank card at
 * 32 and was the same rectangle as Just Caption at 16, which is two different
 * ways of saying the same thing: too many parts, none of them load bearing. The
 * old generator is kept beside this one as make-icon.round1.mjs and nothing
 * builds from it.
 *
 * A zipper is the pun the tool's name is already making, and unlike a box it
 * has a silhouette. The V of two open tapes running down into a slider is the
 * only converging shape in the family, so this is now the icon that cannot be
 * confused with any of the rectangles no matter how small it gets.
 *
 * Round 2, after a redteam pass on 2026-08-28 that found the real defect and
 * refuted the complaint that prompted it.
 *
 * The icon read as a pendant on a cord, and the cause was measurable: every
 * dark pixel sat above y=580 and every gold pixel below it, 59908 against
 * 30184, with not one pixel of either material crossing. The tapes stopped
 * exactly where the slider began. A slider is defined by the chain passing
 * THROUGH it, so an object that merely hangs off the vertex of a V is a pendant
 * no matter how it is drawn. The fix is the closed run of tape below the
 * slider, which round 1 omitted because the pull covered it. The tape is now
 * wider than the pull on purpose, 100 against 66, so it shows either side.
 *
 * Teeth per side is four, not a realistic count: real zipper teeth are 30 a
 * side and become a grey fringe by 64. The old header claimed four survive to
 * 32 and that was false. Measured by deleting the teeth and diffing luminance,
 * at 128 they held full contrast (+0.835 over 172 px) and at 32 only two pixels
 * moved at all, at +0.361. They were 0.875 px thick there. They are now 40
 * units, which is 1.25 px at 32, so they survive as a thickened edge rather
 * than vanishing. That is the correct failure mode; claiming they stay four
 * distinct teeth was not.
 *
 * The two innermost teeth also used to overlap by 967 px, 62 percent of one
 * tooth, because at t=0.22 the mirrored pair were 7.9 units apart while each is
 * longer than 58. Separation is 352t minus 71, so the run now starts at 0.42
 * where the pair clear each other by 77.
 *
 * Round 3. Adding the closed tape satisfied the measurement and still did not
 * read: a plain dark rectangle below the slider looks like a border, and the
 * one thing that would prove it is a zip, the teeth meshing, was exactly what
 * the slider and the pull were sitting on top of. Two changes. The closed run
 * now carries the meshed chain as interlocking teeth down its centre, so the
 * tape below the slider is visibly the same chain as the tape above it. And the
 * pull swings out to the side instead of hanging straight down, because a
 * vertical pull covers the chain it is supposed to be proving.
 *
 * The tile is the house superellipse, exponent 5, drawn at 824 inside 1024, and
 * its path is byte identical to the other tools' because that is the only
 * family check worth trusting.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'build', 'icon.svg');

const CANVAS = 1024;
const ART = 824;          // filling the canvas makes it look oversized in the Dock
const N = 5;              // about what macOS uses; a circular arc reads as wrong
const GRADIENT = { from: '#6d8bff', to: '#8a5cf6' };

// The apex sits INSIDE the slider, not on its top edge. That is the whole fix:
// tape material now exists on both sides of the slider's top, so the chain
// passes through rather than terminating at it.
const APEX = { x: 512, y: 600 };
const TIPS = [{ x: 336, y: 180 }, { x: 688, y: 180 }];
const TAPE = 76;
// at[0] is 0.42 because separation between the mirrored pair is 352t - 71, and
// a 64 long tooth needs about 72 to clear its opposite number.
const TOOTH = { long: 64, short: 40, r: 12, offset: 40, at: [0.42, 0.58, 0.74, 0.90] };
// The closed run below the slider. Wider than the pull so it stays visible.
const CLOSED = { x: 452, y: 590, w: 120, h: 268, r: 24 };
const SLIDER = { x: 424, y: 536, w: 176, h: 112, r: 28 };
// The meshed chain below the slider. Alternating sides is what interlocking
// looks like, and it is the only thing in the mark that proves the tape below
// is the same chain as the tape above.
const MESH = { w: 58, h: 28, r: 9, step: 40, from: 668, count: 5, left: 458, right: 508 };
const NECK = { x: 588, y: 592, w: 46, h: 26, r: 13 };
// Swung clear of the chain rather than hanging over it.
const PULL = { x: 596, y: 596, w: 52, h: 148, r: 26, angle: 34 };

function squirclePath(cx, cy, radius, exponent, steps = 720) {
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * 2 * Math.PI;
    const c = Math.cos(t), s = Math.sin(t);
    const x = cx + radius * Math.sign(c) * Math.abs(c) ** (2 / exponent);
    const y = cy + radius * Math.sign(s) * Math.abs(s) ** (2 / exponent);
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return 'M' + pts.join('L') + 'Z';
}

// Teeth sit on the inner edge of each tape, which is the edge facing the other
// tape. Everything here is derived from the arm direction so the two sides stay
// mirror images even if the tips move.
function teeth(tip) {
  const dx = tip.x - APEX.x, dy = tip.y - APEX.y;
  const len = Math.hypot(dx, dy);
  const ux = dx / len, uy = dy / len;
  let nx = -uy, ny = ux;
  if ((APEX.x - tip.x) * nx < 0) { nx = -nx; ny = -ny; }   // force it to point inward
  const angle = (Math.atan2(ny, nx) * 180) / Math.PI;
  return TOOTH.at.map(t => {
    const cx = APEX.x + dx * t + nx * TOOTH.offset;
    const cy = APEX.y + dy * t + ny * TOOTH.offset;
    return `<rect x="${(cx - TOOTH.long / 2).toFixed(1)}" y="${(cy - TOOTH.short / 2).toFixed(1)}" `
      + `width="${TOOTH.long}" height="${TOOTH.short}" rx="${TOOTH.r}" fill="#eff2f7" `
      + `transform="rotate(${angle.toFixed(2)} ${cx.toFixed(1)} ${cy.toFixed(1)})"/>`;
  }).join('');
}

const mesh = Array.from({ length: MESH.count }, (_, i) =>
  `<rect x="${i % 2 ? MESH.right : MESH.left}" y="${MESH.from + i * MESH.step}" `
  + `width="${MESH.w}" height="${MESH.h}" rx="${MESH.r}" fill="#eff2f7"/>`).join('');

const tapes = TIPS.map(t =>
  `<path d="M${APEX.x},${APEX.y} L${t.x},${t.y}" fill="none" stroke="url(#tape)" `
  + `stroke-width="${TAPE}" stroke-linecap="round"/>`).join('');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${GRADIENT.from}"/>
      <stop offset="1" stop-color="${GRADIENT.to}"/>
    </linearGradient>
    <linearGradient id="tape" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0" stop-color="#3a3a47"/>
      <stop offset="1" stop-color="#1b1b24"/>
    </linearGradient>
    <linearGradient id="metal" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0" stop-color="#ffd166"/>
      <stop offset="1" stop-color="#f0a93c"/>
    </linearGradient>
    <filter id="drop" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="12" stdDeviation="15" flood-color="#0b0910" flood-opacity="0.30"/>
    </filter>
    <clipPath id="sliderBody">
      <rect x="${SLIDER.x}" y="${SLIDER.y}" width="${SLIDER.w}" height="${SLIDER.h}" rx="${SLIDER.r}"/>
    </clipPath>
  </defs>

  <path d="${squirclePath(CANVAS / 2, CANVAS / 2, ART / 2, N)}" fill="url(#bg)"/>

  <g filter="url(#drop)">
    ${tapes}
    ${TIPS.map(teeth).join('')}
    <rect x="${CLOSED.x}" y="${CLOSED.y}" width="${CLOSED.w}" height="${CLOSED.h}" rx="${CLOSED.r}" fill="url(#tape)"/>
    ${mesh}

    <g transform="rotate(${PULL.angle} ${PULL.x + PULL.w / 2} ${PULL.y})">
      <rect x="${NECK.x}" y="${NECK.y}" width="${NECK.w}" height="${NECK.h}" rx="${NECK.r}" fill="#f0a93c"/>
      <rect x="${PULL.x}" y="${PULL.y}" width="${PULL.w}" height="${PULL.h}" rx="${PULL.r}" fill="url(#metal)"/>
    </g>
    <rect x="${SLIDER.x}" y="${SLIDER.y}" width="${SLIDER.w}" height="${SLIDER.h}" rx="${SLIDER.r}" fill="url(#metal)"/>
    <g clip-path="url(#sliderBody)">
      <rect x="${SLIDER.x}" y="${SLIDER.y}" width="${SLIDER.w}" height="${SLIDER.r}" fill="#ffffff" opacity="0.18"/>
    </g>
  </g>
</svg>
`;

fs.writeFileSync(out, svg);
console.log(`build/icon.svg written, tile ${ART} inside ${CANVAS}, exponent ${N}`);
