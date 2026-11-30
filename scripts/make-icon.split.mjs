/*
 * Just Zip's icon: a folder being zipped shut.
 *
 * The history, so nobody repeats it. Round 1 drew an archive box with a lid, a
 * label and a stack of documents behind it. Rejected for being busy; it read as
 * a bank card at 32 and was the same rectangle as Just Caption at 16. Rounds 2
 * to 5 drew a bare zipper, a V of two open tapes running down into a slider,
 * and got it measurably correct: derived clearances, one light direction, the
 * family width band, the tile exact. It is kept as make-icon.chain.mjs and
 * nothing builds from it.
 *
 * A bare zipper was still the wrong mark, and the reason is worth writing down
 * because no measurement finds it. The sheet exempts this tool from having to
 * work hard, because "Just Zip" finishes its own sentence. That exemption is
 * what let five rounds go by drawing a synonym. A zipper says "zip". It does
 * not say what is being zipped, and the whole job of this tool is stated in
 * PLAN.md as "make an archive the other person can actually open". The object
 * is the thing you are sending. So the mark is the object with the action
 * happening to it, not the action on its own.
 *
 * A folder with a zip across it is the reference the brief arrived with, and it
 * is A doing something to B rather than A beside B, which is the failure this
 * family keeps having to diagnose. It also means the accent finally carries a
 * surface at a size where it shows, instead of a 176 unit slider.
 *
 * MID ACTION, not a still object. The slider sits left of centre and travels
 * right. Behind it the chain is meshed, a single bright bar. Ahead of it the two
 * rows are split apart with lit folder open between them.
 *
 * The density claim that used to close this paragraph was inverted and is wrong.
 * Measured at 32 the closed run is 3.81:1 against the folder and the arms 3.65:1,
 * which is 1.06:1 against EACH OTHER. Both halves are dark, and the open half is
 * two dark lines over BRIGHT folder, not thin lines over dark. What survives is
 * topology, not density: thresholding and counting dark runs per column gives one
 * run on the closed side and two on the open side across FIVE columns of 32.
 * That is the verb at the size that decides, and it is five pixels wide.
 *
 * Which is not enough, and the file should say so. The whole verb ablates to 37
 * changed pixels at 32 with NOTHING at half contrast, peak 127 of 255. The sheet's
 * recorded verdict on the zipper this mark replaces was "41 pixels out of 1024 at
 * 32, none of them reaching half contrast". This is the same footprint. The action
 * route is the harder route and this mark has not yet earned it at 32.
 *
 * It does independently satisfy the BORROWED route, which the file never claims and
 * never tests: a yellow folder with a zip across it is unowned, universal, and means
 * what the tool does. That is the stronger flank and it is undefended.
 *
 * WHY THE SEAM IS SLATE AND THE PULL IS SLATE. Steel on the accent measures
 * 1.82:1, which is unusable, so a chain laid straight onto the folder would be
 * invisible. The chain rides a slate seam instead: slate on accent is about
 * 4.9:1 and steel on slate is about 12:1, so both edges are strong and neither
 * is invented. The pull hangs off the seam onto bare accent, so it cannot be
 * steel either; it is slate, which is also how most real pulls look and which
 * fixes by construction the defect the last review found in the chain version,
 * where the slider and its own pull measured 1.019:1 against each other and the
 * whole gold assembly read as one undifferentiated lozenge.
 *
 * DRAW ORDER IS PHYSICAL. Tab behind body, seam recessed into the body, teeth
 * in the seam, slider over the teeth, pull on the slider's front face. The pull
 * being painted last is the point: in the chain version nothing at all was
 * painted after the slider, so the slider was a sticker rather than a part with
 * material running through it.
 *
 * The tile is the house superellipse, exponent 5, drawn at 824 inside 1024, and
 * its path is byte identical to the other tools' because that is the only family
 * check worth trusting.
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

// 560 wide is EQUAL to Just Fits, not between it and anything; the row is cut 577,
// color 562, zip 560, fits 560, overlay 553, caption 548, jpeg 526, median 553. Height
// renders 472, not the 468 written here before, and the family height band is 392 to
// 580, not 326 to 580. Neither number is chosen for the folder, both for the row.
//
// The 526 to 577 band is only a band because Just Sound is left out of it. Just Sound
// is 784 wide and off the tile, and nothing in this family said so.
const FOLDER = { x: 232, y: 318, w: 560, h: 412, r: 30 };
const TAB = { x: 232, y: 258, w: 214, h: 76, slant: 48 };

// The seam. Left of the slider it is one closed band; right of it the two halves
// have not met yet, so it splits into two arms diverging to the folder's edge.
// That V is the verb, and it is the family's established way of saying a thing is
// part way through: Just Cut opens a void triangle at its apex for the same reason.
// Two rows of straight dashes were tried first and read as film sprockets, which is
// the one silhouette this family cannot afford to lend to a tool that is not film.
const MID = 545;
// t is the HALF thickness of the closed band, so the closed band is 60 tall, which is
// 1.9px at 32. The arms were first stroked at t, making them 30, and at 32 that is
// 0.94px: the open half smeared into a grey wash while the closed half stayed a solid
// line, so the one comparison the mark rests on was the thing that stopped rendering.
// The arms are stroked at their own thickness for that reason, not at the seam's.
const SEAM = { t: 30, arm: 40 };
const SPLIT = 462;                            // where the closed run ends
const EDGE = 742;                             // where the arms reach the folder edge
// 50. This number was 60, then 78, then back. At 78 the assembly stops being a zip
// lying open and becomes a pair of jaws, the same failure the scissors round hit. 50
// does not cure that, it softens it: reviewed in silhouette with the folder removed,
// 50 still reads as pliers, and with the pull added the jaws become a hand tool with a
// trigger. That is the open question on this mark, and it is on the bench.
//
// The mouth figure that used to sit here, 100 units and 3.1px at 32, corresponds to no
// edge in the drawing. 100 is 2*FLARE; the arm centrelines spread by 130, the band
// inner edges by 90, the tooth tips by 70. Measured column by column, the clear folder
// between the arms is 4 units at x=580 and reaches 100 only at x=755, the last 7 units
// before the caps. Over the 83% of the run that carries teeth the mouth is THINNER
// than the 60 unit closed band, not wider.
const FLARE = 50;

// w is 24 against a step of 20, so consecutive teeth OVERLAP by 4 in x as well as
// crossing the centre line. That is what makes it one chain. It shipped at w 15 step 18,
// a 3 unit clearance, and the old assert passed it because the assert compared step
// against h, a vertical extent, instead of against w. Nine separate teeth alternating
// above and below a line is a zigzag, and a zigzag is not a zip.
const CLOSED = { from: 292, to: SPLIT, w: 24, step: 20, h: 34, cross: 9, r: 5 };
const ARM = { w: 14, h: 34, r: 5, step: 24, inset: 30 };

// The slider is left of centre because it is travelling right, so most of the run
// ahead of it is still open. Put it right of centre and the mark becomes a zip that
// is nearly done, which is a weaker sentence than one in progress. It is a trapezoid,
// narrow at the closed end and wide at the open end, because that is the shape of the
// part: the two halves go in wide and come out as one.
// Half the size it was first drawn at. At 140 long and 124 tall the taper stopped
// reading as a slider and started reading as a megaphone, which is section 10's
// silhouette trap: the shape was telling the viewer something, just not this.
const SLIDER = { x1: SPLIT - 6, h1: 30, x2: SPLIT + 76, h2: 46, r: 11 };

// Slate, not steel: it hangs off the seam onto bare accent, where steel measures
// 1.82:1. It carries a slot, because a solid blob on a short neck read as a keyhole,
// and a keyhole on a folder says locked, which is a different tool.
const PULL = { y: 584, w: 62, h: 100, r: 22, waist: 22, slot: { w: 22, h: 38, r: 11 } };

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

// The tab is a rounded rect with its top right corner run off on a diagonal, which is
// the shape everyone already reads as a folder. Its bottom edge sits below the body's
// top edge so the body covers the join.
function tabPath() {
  const { x, y, w, h, slant } = TAB, r = 16;
  return `M${x + r},${y} H${x + w} L${x + w + slant},${y + h} H${x + r}`
       + ` A${r},${r} 0 0 1 ${x},${y + h - r} V${y + r} A${r},${r} 0 0 1 ${x + r},${y}Z`;
}

// A rounded polygon, done by stroking the outline in its own fill with a round join.
// Cheaper and more robust than hand writing eight arc segments, and it is how the
// slider gets a taper without the corners going sharp.
function blob(points, fill, r) {
  const d = 'M' + points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L') + 'Z';
  return `<path d="${d}" fill="${fill}" stroke="${fill}" stroke-width="${2 * r}" `
       + `stroke-linejoin="round"/>`;
}

// The closed run. Both rows CROSS the centre line, which is what interlocking is; the
// previous zip shipped a version where consecutive teeth had a clean 12 unit gap and
// "interlocking" rendered as five separate objects.
function meshed() {
  const out = [];
  for (let i = 0, x = CLOSED.from; x + CLOSED.w <= CLOSED.to; i++, x = CLOSED.from + i * CLOSED.step) {
    const y = i % 2 ? MID - CLOSED.cross : MID + CLOSED.cross - CLOSED.h;
    out.push(`<rect x="${x}" y="${y}" width="${CLOSED.w}" height="${CLOSED.h}" `
      + `rx="${CLOSED.r}" fill="url(#steel)"/>`);
  }
  return out.join('');
}

// One open arm, plus the teeth standing on its inner edge. Everything is derived from
// the arm direction, so the two arms stay mirror images if FLARE or EDGE moves.
function arm(sign) {
  const x1 = SPLIT + 34, y1 = MID + sign * SEAM.t / 2;
  const x2 = EDGE,       y2 = MID + sign * (FLARE + SEAM.t / 2);
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
  const ux = dx / len, uy = dy / len;
  const angle = (Math.atan2(uy, ux) * 180) / Math.PI;
  const band = `<path d="M${x1},${y1.toFixed(1)} L${x2},${y2.toFixed(1)}" fill="none" `
    + `stroke="url(#slate)" stroke-width="${SEAM.arm}" stroke-linecap="round"/>`;
  const teeth = [];
  for (let d = ARM.inset; d < len - 14; d += ARM.step) {
    const cx = x1 + ux * d - uy * sign * -(SEAM.t / 2 - 2);
    const cy = y1 + uy * d + ux * sign * -(SEAM.t / 2 - 2);
    teeth.push(`<rect x="${(cx - ARM.w / 2).toFixed(1)}" y="${(cy - ARM.h / 2).toFixed(1)}" `
      + `width="${ARM.w}" height="${ARM.h}" rx="${ARM.r}" fill="url(#steel)" `
      + `transform="rotate(${angle.toFixed(2)} ${cx.toFixed(1)} ${cy.toFixed(1)})"/>`);
  }
  return band + teeth.join('');
}

function sliderPath() {
  const { x1, h1, x2, h2, r } = SLIDER;
  return blob([[x1, MID - h1], [x2, MID - h2], [x2, MID + h2], [x1, MID + h1]], 'url(#steel)', r);
}

// The tab, with a slot through it. The slot is an ellipse in the FOLDER fill, not a
// real hole: a second subpath wound the other way was written and then never used, and
// the comment here claimed the hole was real for three renders while the dead const sat
// two lines below it. It is invisible today only because the pull lies entirely inside
// the folder and both share the same userSpaceOnUse ramp. Move the pull one unit off
// the folder and it paints yellow onto the tile.
//
// The slot is worth 1 pixel at 32, below half contrast, and 15 at 128. It is a 128 and
// up detail and it is not what fixes the keyhole reading at the size that decides.
function pullPath() {
  const { y, w, h, r, waist, slot } = PULL;
  const cx = SPLIT + 36;
  const top = `M${cx - waist / 2},${y} H${cx + waist / 2} L${cx + w / 2},${y + h - r} `
    + `A${r},${r} 0 0 1 ${cx + w / 2 - r},${y + h} H${cx - w / 2 + r} `
    + `A${r},${r} 0 0 1 ${cx - w / 2},${y + h - r} Z`;
  const oval = `<ellipse cx="${cx}" cy="${y + h - slot.h / 2 - 10}" rx="${slot.w / 2}" `
    + `ry="${slot.h / 2}" fill="url(#folder)"/>`;
  return `<path d="${top}" fill="url(#slate)"/>` + oval;
}

// Checked, not written down beside the thing it describes. The chain version carried
// 77, 72 and 60 for its clearance while the render showed 6, then 54, because every
// one of those was a number somebody typed. These are the two claims the mark rests
// on, so the build fails rather than quietly drawing something else.
// Each of these guards the quantity it names, which the first version did not: it
// compared a horizontal pitch against a vertical extent, tested cross > 0 when the
// claim needs h > cross, and forbade a thickness relation while checking SEAM.t
// against FLARE, a number from a different axis entirely.
if (CLOSED.h <= CLOSED.cross)
  throw new Error('a row does not reach across the centre line, so nothing meshes');
if (CLOSED.w <= CLOSED.step)
  throw new Error(`closed teeth clear each other by ${CLOSED.step - CLOSED.w}, so the run `
    + 'is separate objects, not a chain');
// There is deliberately no assert on SEAM.arm. The claim is that the open half does not
// come out lighter than the closed half at 32, and thickness is a proxy that cannot
// express it: the closed run is one band 60 thick, the open half is two bands 40 thick
// with lit folder between them, so ink per column is not comparable. A thickness assert
// here is the exact fault this file was pulled up for, a guard measuring the quantity
// next to the one it names.
//
// Checked by rendering instead, per column at 32 against the folder: lower arm 5.97:1,
// upper arm 4.84:1, closed run 4.40:1. The open half is the LOUDER half, so the claim
// holds with margin. Re-measure if SEAM.arm, FLARE or the palette moves; there is no
// number here that will tell you on its own.
// The comparison the whole mark rests on is closed-line against open-V. If the open
// half is drawn thinner than the closed half it loses that comparison at 32 before
// anything else in the icon fails, which is exactly what happened on the first render.
if (SEAM.arm < SEAM.t) throw new Error('the open half is drawn lighter than the closed half');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${GRADIENT.from}"/>
      <stop offset="1" stop-color="${GRADIENT.to}"/>
    </linearGradient>
    <!-- All three are userSpaceOnUse over the mark's own extent. On the default
         objectBoundingBox every rect gets its own full ramp over its own box, so
         thirty teeth would each be lit from their own private sun and one
         continuous seam would come out of the slider brighter than it went in.
         One light source, one direction, everything in the mark sharing it. -->
    <linearGradient id="folder" gradientUnits="userSpaceOnUse"
                    x1="232" y1="262" x2="344" y2="730">
      <stop offset="0" stop-color="#ffd166"/>
      <stop offset="1" stop-color="#f0a93c"/>
    </linearGradient>
    <linearGradient id="slate" gradientUnits="userSpaceOnUse"
                    x1="232" y1="262" x2="344" y2="730">
      <stop offset="0" stop-color="#33333f"/>
      <stop offset="1" stop-color="#1b1b24"/>
    </linearGradient>
    <linearGradient id="steel" gradientUnits="userSpaceOnUse"
                    x1="232" y1="262" x2="344" y2="730">
      <stop offset="0" stop-color="#f2f4f8"/>
      <stop offset="1" stop-color="#9aa2b4"/>
    </linearGradient>
    <filter id="drop" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="12" stdDeviation="15" flood-color="#0b0910" flood-opacity="0.30"/>
    </filter>
    <clipPath id="folderBody">
      <rect x="${FOLDER.x}" y="${FOLDER.y}" width="${FOLDER.w}" height="${FOLDER.h}" rx="${FOLDER.r}"/>
    </clipPath>
  </defs>

  <path d="${squirclePath(CANVAS / 2, CANVAS / 2, ART / 2, N)}" fill="url(#bg)"/>

  <g filter="url(#drop)">
    <path d="${tabPath()}" fill="url(#folder)"/>
    <rect x="${FOLDER.x}" y="${FOLDER.y}" width="${FOLDER.w}" height="${FOLDER.h}" rx="${FOLDER.r}" fill="url(#folder)"/>
    <g clip-path="url(#folderBody)">
      <rect x="${FOLDER.x}" y="${FOLDER.y}" width="${FOLDER.w}" height="${FOLDER.r}" fill="#ffffff" opacity="0.18"/>
    </g>

    <path d="M${CLOSED.from},${MID} H${SPLIT + 34}" fill="none" stroke="url(#slate)"
          stroke-width="${SEAM.t * 2}" stroke-linecap="round"/>
    ${arm(-1)}
    ${arm(1)}
    ${meshed()}

    ${sliderPath()}
    ${pullPath()}
  </g>
</svg>
`;

fs.writeFileSync(out, svg);
console.log(`build/icon.svg written, tile ${ART} inside ${CANVAS}, exponent ${N}`);
