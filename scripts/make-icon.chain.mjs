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
 * slider, which round 1 omitted because the pull covered it. The run is 120
 * wide against a 52 wide pull, and since round 4 the pull swings clear of it
 * entirely, so the width margin is belt and braces rather than the mechanism.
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
 * longer than 58. The clearance is now derived from the V rather than tuned
 * alongside it, see CLEARANCE below, and the derivation is asserted against the
 * render so it cannot go stale the way the old 352t minus 71 did.
 *
 * Round 3. Adding the closed tape satisfied the measurement and still did not
 * read: a plain dark rectangle below the slider looks like a border, and the
 * one thing that would prove it is a zip, the teeth meshing, was exactly what
 * the slider and the pull were sitting on top of. Two changes. The closed run
 * now carries the meshed chain as interlocking teeth down its centre, so the
 * tape below the slider is visibly the same chain as the tape above it. And the
 * pull leans off plumb, which is a hold rather than a rest.
 *
 * That lean is NOT for clearance, whatever earlier drafts of this header said.
 * Measured against the closed run, a vertical pull clears by 25 units and the
 * shipped lean clears by 5, so the lean costs clearance and buys the verb. It
 * is the one number in this file set by reading rather than by measuring, and
 * it is on the bench as pullangle-*.png for exactly that reason.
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
// Measured against the family: the mark was 428 wide by 716 tall while every sibling
// sits 526 to 563 wide and 326 to 568 tall. It was the only one taller than it was
// wide. The V is now shallower and the run below it shorter, which costs nothing in
// meaning because the V is the part that says zip.
// Both entries are sheet swatches only: slate, accent block, steel. Nothing mixed.
const PALETTES = {
  slate:  { tape: ['#33333f', '#1b1b24'], metal: ['#ffd166', '#f0a93c'] },
  orange: { tape: ['#ffd166', '#f0a93c'], metal: ['#f2f4f8', '#9aa2b4'] },
};
const PALETTE = PALETTES[process.env.ZIP_PALETTE || 'slate'];

const APEX = { x: 512, y: 560 };
const TIPS = [{ x: 268, y: 300 }, { x: 756, y: 300 }];
const TAPE = 76;
const TOOTH = { long: 64, short: 40, r: 12, offset: 40, at: [0.36, 0.52, 0.68, 0.84] };

// Derived from the V so it cannot go stale when the V moves, and checked against the
// render at the bottom of this file so it cannot go stale quietly either. Previous
// headers carried 77, 72 and 60 for this number while the render showed 6, then 54.
//
// A tooth is a long x short rect ROTATED onto the tape normal, so what reaches inward
// is not TOOTH.long/2, it is the corner: long/2 along the normal plus short/2 along the
// tape, less what the rx=12 rounding takes back off that corner. Getting this wrong is
// how the first version of this same function returned 70.7 against a measured 53.
function clearanceAt(t) {
  const dx = TIPS[1].x - APEX.x, dy = TIPS[1].y - APEX.y;
  const len = Math.hypot(dx, dy);
  const nx = Math.abs(dy / len), ny = Math.abs(dx / len);   // inward normal components
  const reach = (TOOTH.long / 2) * nx + (TOOTH.short / 2) * ny - TOOTH.r * (nx + ny - 1);
  return 2 * (dx * t - TOOTH.offset * nx - reach);
}
// The closed run below the slider. Wider than the pull so it stays visible.
const CLOSED = { x: 452, y: 550, w: 120, h: 212, r: 24 };
const SLIDER = { x: 424, y: 496, w: 176, h: 112, r: 28 };
// The meshed chain below the slider. Alternating sides is what interlocking
// looks like, and it is the only thing in the mark that proves the tape below
// is the same chain as the tape above.
// step is deliberately smaller than h. That is what makes it a mesh: consecutive teeth
// overlap by 6 vertically and 8 horizontally, so the chain reads as one interlocked
// object. At step 40 it was five separate rectangles with clean gaps between them,
// which is a ladder, not a zip.
const MESH = { w: 58, h: 28, r: 9, step: 22, from: 620, count: 6, left: 458, right: 508 };
const NECK = { x: 596, y: 552, w: 50, h: 26, r: 13 };
// Swung clear of the chain rather than hanging over it.
// 16 degrees, not 24. At 24 the swung tip lands at x 576 and grazes the closed run's
// right edge at 572, which put the pull back on top of the thing it is meant to sit
// beside.
const PULL = { x: 610, y: 556, w: 52, h: 148, r: 26, angle: 16 };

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
      + `width="${TOOTH.long}" height="${TOOTH.short}" rx="${TOOTH.r}" fill="url(#steel)" `
      + `transform="rotate(${angle.toFixed(2)} ${cx.toFixed(1)} ${cy.toFixed(1)})"/>`;
  }).join('');
}

const mesh = Array.from({ length: MESH.count }, (_, i) =>
  `<rect x="${i % 2 ? MESH.right : MESH.left}" y="${MESH.from + i * MESH.step}" `
  + `width="${MESH.w}" height="${MESH.h}" rx="${MESH.r}" fill="url(#steel)"/>`).join('');

const tapes = TIPS.map(t =>
  `<path d="M${APEX.x},${APEX.y} L${t.x},${t.y}" fill="none" stroke="url(#tape)" `
  + `stroke-width="${TAPE}" stroke-linecap="round"/>`).join('');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${GRADIENT.from}"/>
      <stop offset="1" stop-color="${GRADIENT.to}"/>
    </linearGradient>
    <!-- Two palettes on the bench. "slate" is a dark tape carrying steel teeth and a
         gold slider, which is the family's usual reading of accent-as-subject. "orange"
         inverts it after the reference the brief came with, a warm body with a steel zip
         run across it: the tape takes the accent block and every metal part goes steel.
         The inversion is not decoration. It moves the subject, the slider, off gold on
         purple at about 2.2:1 and onto steel at roughly 12:1, which is the one finding
         the last review could not get at by moving geometry. -->
    <!-- All three are userSpaceOnUse, which is the whole point. On the default
         objectBoundingBox every rect gets its own full ramp over its own box, so
         one continuous tape was lit by three separate lights and came out of the
         slider 47 percent BRIGHTER than it went in. One light source over the
         mark's own extent, 230..794 by 262..762, is what the sheet asks for, and
         it pays for itself twice: the parts now differ from each other by where
         they sit, which is the only internal edge the gold assembly has. -->
    <linearGradient id="tape" gradientUnits="userSpaceOnUse"
                    x1="230" y1="262" x2="343" y2="762">
      <stop offset="0" stop-color="${PALETTE.tape[0]}"/>
      <stop offset="1" stop-color="${PALETTE.tape[1]}"/>
    </linearGradient>
    <linearGradient id="metal" gradientUnits="userSpaceOnUse"
                    x1="230" y1="262" x2="343" y2="762">
      <stop offset="0" stop-color="${PALETTE.metal[0]}"/>
      <stop offset="1" stop-color="${PALETTE.metal[1]}"/>
    </linearGradient>
    <linearGradient id="steel" gradientUnits="userSpaceOnUse"
                    x1="230" y1="262" x2="343" y2="762">
      <stop offset="0" stop-color="#f2f4f8"/>
      <stop offset="1" stop-color="#9aa2b4"/>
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

    <rect x="${SLIDER.x}" y="${SLIDER.y}" width="${SLIDER.w}" height="${SLIDER.h}" rx="${SLIDER.r}" fill="url(#metal)"/>
    <g clip-path="url(#sliderBody)">
      <rect x="${SLIDER.x}" y="${SLIDER.y}" width="${SLIDER.w}" height="${SLIDER.r}" fill="#ffffff" opacity="0.18"/>
    </g>
    <g transform="rotate(${PULL.angle} ${PULL.x + PULL.w / 2} ${PULL.y})">
      <rect x="${NECK.x}" y="${NECK.y}" width="${NECK.w}" height="${NECK.h}" rx="${NECK.r}" fill="url(#metal)"/>
      <rect x="${PULL.x}" y="${PULL.y}" width="${PULL.w}" height="${PULL.h}" rx="${PULL.r}" fill="url(#metal)"/>
    </g>
  </g>
</svg>
`;

// The innermost pair is the only one that can merge. Measured off the render at 1024
// it is 53.0; if this derivation ever drifts from that by more than an antialias width
// the number in the comments has stopped describing the drawing, which is the whole
// failure this function exists to prevent.
const CLEARANCE = clearanceAt(TOOTH.at[0]);
if (Math.abs(CLEARANCE - 53.0) > 2) {
  throw new Error(`innermost tooth clearance is ${CLEARANCE.toFixed(1)}, measured 53.0. `
    + `Re-measure the render and update both, or the header is lying again.`);
}

fs.writeFileSync(out, svg);
console.log(`build/icon.svg written, tile ${ART} inside ${CANVAS}, exponent ${N}`);
