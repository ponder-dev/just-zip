/*
 * Just Zip's icon: a folder zipped shut along its mouth.
 *
 * The history, because it is five rounds long and none of it should be repeated.
 * Round 1 drew an archive box with a lid, a label and a stack of documents, and
 * was rejected for being busy; it read as a bank card at 32. Rounds 2 to 5 drew
 * a bare zipper, a V of two open tapes running into a slider, and got it
 * measurably right: derived clearances asserted against the render, one light
 * direction, the family width band, the tile exact. Round 6 put that zipper onto
 * a folder and left it half done, mid-zip, with the run split open ahead of the
 * slider. FOUR are kept beside this one, make-icon.round1.mjs, make-icon.chain.mjs,
 * make-icon.split.mjs and make-icon.sticker.mjs, and nothing builds from any of them.
 *
 * WHY A FOLDER AT ALL. The tool sheet exempts this tool from working hard,
 * because "Just Zip" finishes its own sentence, and that exemption is what let
 * five rounds go by drawing a synonym. A zipper says "zip". It does not say what
 * is being zipped, and PLAN.md states the job as "make an archive the other
 * person can actually open". The object is the thing you are sending.
 *
 * WHY IT IS CLOSED. Round 6 argued the ACTION route, mid-zip, and the sheet is
 * explicit that the action route carries a burden the borrowed route does not:
 * the action has to be legible at 32, not merely present at 1024. Measured, that
 * verb ablated to 37 changed pixels at 32 with NOTHING at half contrast, against
 * the sheet's own recorded verdict on the bare zipper it replaced, "41 pixels out
 * of 1024 at 32, none of them reaching half contrast". Same footprint, same
 * failure. It also cost two things measurement did find: the open V read as
 * pliers in silhouette and, with the pull added, as a hand tool with a trigger.
 *
 * Meanwhile the mark already satisfies the BORROWED route and round 6 never
 * claimed it. A yellow folder with a zip across it is unowned, is not encumbered,
 * and means exactly what this tool does. Both of the sheet's borrowing tests
 * pass. So this closes the zip and defends the stronger flank on purpose, rather
 * than half defending the harder one.
 *
 * TWO PLANES, AND THE ZIP ON THE SEAM BETWEEN THEM. A folder drawn as one
 * rectangle is a shape. Drawn as a back panel and a front panel it is a container,
 * and the line where they meet is its mouth. That is where a zip belongs: across
 * the middle of a folder it is decoration, along the opening it is the mechanism.
 * The two panels take the SAME accent ramp over the mark's own extent, so the
 * tone difference between them is one light source falling on two heights rather
 * than two invented colours, and the front panel carries the sheet's lit edge
 * where it stands proud. Slider parked at the right hand end, because a pull
 * floating in the middle of a run that is closed on both sides is nonsense.
 *
 * WHY THE SEAM IS SLATE AND THE PULL IS SLATE. Steel on the accent measures
 * 1.08:1, so a chain laid straight onto the folder would be invisible. The chain
 * rides a slate seam: slate on accent is about 9:1 and steel on slate about 8.4:1.
 * The pull hangs off the seam onto bare accent, so it cannot be steel either.
 *
 * TEETH PITCH IS A MEANING, NOT A TEXTURE. Round 6 ran 18 unit teeth, which is
 * 0.56 px at 32, below what can resolve, and 2.25 px at 128, where the render
 * visibly beat on a four tooth cycle. They could be deleted without changing the
 * 32 px silhouette by a single pixel while costing the seam half its contrast
 * against the folder. The run is longer now, so they are coarser.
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

// 560 wide is equal to Just Fits and one off Just Color; the row is cut 577,
// color 562, zip 560, fits 560, overlay 553, caption 548, jpeg 526, median 553.
// The family height band is 392 to 580. Neither number is chosen for the folder,
// both are chosen for the row of eight.
//
// The 526 to 577 band is only a band because Just Sound is left out of it. Just
// Sound is 784 wide and off the tile, and nothing in this family said so.
const LEFT = 232, RIGHT = 792, TOP = 258, BOTTOM = 730;

const TAB = { x: LEFT, y: TOP, w: 214, h: 78, slant: 48 };
const BACK = { x: LEFT, y: 300, w: RIGHT - LEFT, h: BOTTOM - 300, r: 30 };
// The front panel's top edge IS the folder's mouth, and the seam sits on it.
const FRONT = { x: LEFT, y: 470, w: RIGHT - LEFT, h: BOTTOM - 470, r: 30 };

const MID = FRONT.y;
// Inset by the cap radius plus 16, not by 16. The round linecap adds a full SEAM.t
// past each end, so at an inset of 16 the seam poked 16 units OFF the folder on both
// sides and took the mark to 592 wide, past the family band's 577 ceiling.
// Edge to edge, clipped to the folder rather than inset with round caps. Two reasons.
// A zip closes the whole mouth, so a band that stops short of both sides is a stripe
// painted on a folder rather than the thing holding it shut. And the two panels are one
// surface at two heights under one light, which is a real step but a soft one, 1.15:1
// measured; running the seam the full width makes the join a hard edge along its entire
// length instead of only in the 48 units at each end that the inset version left showing.
// t is the HALF thickness; the drawn band is t*2 = 64. Read it against anything else with
// care: SEAM.t = 32 sitting beside FRONT.r = 30 reads as the lit edge clearing the seam by
// 2, and it did not, it was buried by 34. See the note on the back panel's lit edge.
const SEAM = { t: 32 };

// 116 by 80, wider than tall, and the pull hangs OFF CENTRE. Those two facts are one
// decision and neither works without the other.
//
// The block was drawn wide first and read as an arrowhead pointing down the chain. Stood
// upright at 80 by 116 it stopped being an arrowhead and started being a vertical
// assembly: a tall block with a tab centred under it is a shape whose whole axis runs top
// to bottom, so the zip looked like it should run that way too. Rotating it back on its
// own would just return the first fault.
//
// What settles it is where the pull hangs. Centred, the slider and the tab share one
// vertical axis and the eye reads them as a single vertical object sitting on a
// horizontal line, which is why it kept wanting to rotate. Hung to one side, the tab is
// visibly hanging OFF something, and the thing it hangs off is the run, so the run reads
// as the axis and the tab as an attachment to it. Perpendicular is what makes it hang.
const SLIDER = { cx: 712, w: 116, h: 80, r: 18 };
const PULL_OFF = 20;      // how far the pull sits off the slider's centre, toward the end
// The lug: a short slate bar across the slider's lower edge that the bail hooks onto.
// Without it the hanger just started somewhere on the slider's face and the pull read as
// laid ON the slider rather than hung FROM it. It is a horizontal line against a stack of
// vertical parts, which is the whole of why it reads as a join.
// The MOUNT: the raised steel plate on the slider's face that the bail is pinned to.
// Three quarters of the slider's width, centred on it both ways, and the hanger comes out
// of it rather than out of nothing. This replaces a slate lug that sat on the slider's
// lower EDGE: an edge detail cannot make something look attached, because a bail pinned to
// the bottom lip of a slider is still a bail resting against a wall. The join has to be at
// the centre of the face, which is where a real slider's pin is.
//
// It has to be visible without inventing a colour, and a shape filled with the same
// userSpaceOnUse ramp over the same coordinates is invisible by definition. So it takes
// the steel ramp anchored to ITS OWN height: the full light-to-dark run happens over 34
// units instead of the slider's 80, which is a plate standing proud of a plate, and it is
// derived from the same two sheet stops as everything else steel here.
const MOUNT = { w: SLIDER.w * 0.75, h: 34, r: 12 };
// Which way the plate's ramp runs is on the bench, not decided. Lit from above is what the
// rest of the mark does and is physically the same light; flipped puts the plate's light
// stop against the slider's deep end and its deep stop against the slider's light end,
// which is a bigger step at both edges and a second light source. Set ZIP_MOUNT=flip.
const MOUNT_FLIP = process.env.ZIP_MOUNT === 'flip';
const PLATE = MOUNT_FLIP ? ['#9aa2b4', '#f2f4f8'] : ['#f2f4f8', '#9aa2b4'];
// There is no top stop. One was added when the rewritten assert found bare seam running
// past the slider, and as a PART it is correct: a real zip has a block there for the
// slider to park against. Drawn at this size it is a single isolated tooth-shaped object
// standing on its own and it reads as a mistake. The space is closed by moving the slider
// toward the end instead, and the tooth that would have been out there is spent at the
// OTHER end, where the chain started 18 units short of the seam and left a gap nobody had
// looked at. Being right about the mechanism is not the same as it drawing.

// 34 wide on a 28 pitch: consecutive teeth overlap by 6 in x as well as crossing
// the centre line by 9 either way, so the run is one chain and not a row of
// separate objects. 28 units is 0.88 px at 32 and 3.5 px at 128, against round 6's
// 18 units, which beat visibly at 128 and could not resolve at all at 32.
// `to` runs PAST the slider's leading edge on purpose, so the last tooth carries on
// underneath it. The loop places a tooth only while x + w <= to, so stopping `to` at the
// slider's edge left whatever remainder did not divide evenly as a gap: 12 units of bare
// slate between the chain and the slider, which is not how a zip works. The slider is
// painted after the chain, so the overrun is covered and the two are continuous whatever
// the pitch divides to.
const CLOSED = { from: 234, to: SLIDER.cx, w: 34, step: 28, h: 38, cross: 9, r: 8 };

// neck reaches UP into the slider body, so the two are one object rather than a tab
// floating below a block. It shipped once with a 36 unit gap between them.
// The hanger and the tab are two parts, not one waisted shape. Drawn as one path with
// a pinched middle it read as a single blob on a stalk, and every attempt to fix it by
// changing the blob's proportions moved the problem rather than solving it: at a long
// neck the pair read as a hatchet, at a short one as a keyhole, which on a folder says
// locked and is a different tool.
//
// A real pull is a bail hanging off the slider's lug with a tab hanging off that, and
// drawing it as two parts is what makes it read as one. The hanger's top is INSIDE the
// slider so the two connect, and the tab's top is inside the hanger for the same reason.
const PCX = SLIDER.cx + PULL_OFF;
// On the bench: the pull in the sheet's object red instead of slate. ZIP_PULLCOL=hanger
// puts it on the bail alone, =pull puts it on the bail and the tab.
const PULLCOL = process.env.ZIP_PULLCOL || 'slate';
const HANG_FILL = PULLCOL === 'slate' ? 'url(#slate)' : 'url(#red)';
const TAB_FILL  = PULLCOL === 'pull'  ? 'url(#red)'   : 'url(#slate)';
// top is inside the MOUNT, not merely inside the slider. The hanger being drawn after the
// mount is what makes it emerge FROM it rather than sit on it.
const HANGER = { w: 28, top: 456, h: 80, r: 14 };
// A plain rounded rect, not a shape that widens downward, and the slot sits HIGH in it
// rather than centred. Both of those are the difference between a zip pull and a
// padlock: a body that flares to a rounded base with a hole in the middle of it is a
// padlock in any silhouette test, and this family has already lost three rounds to
// shapes that drew the right mechanism and said the wrong word.
// The slot is HORIZONTAL and that is the whole fix. Proportions were not: at 76x104
// with a tall slot, and again at 96x88 with a round one, the tab plus the hanger read
// as a padlock every time, because a slate body hanging off a slate stub with a
// VERTICAL hole in it is a padlock in any silhouette, whatever its aspect ratio. A zip
// pull's slot runs across the tab, which is where the bail passes through it, and a
// padlock's keyhole never does. One rotated rectangle separates the two objects.
const TAB2 = { top: 522, w: 70, h: 92, r: 22, slot: { w: 40, h: 18, top: 548 } };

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

// A rounded rect with its top right corner run off on a diagonal, which is the
// shape everyone already reads as a folder tab. Its bottom edge sits below the
// back panel's top edge so the panel covers the join.
function tabPath() {
  const { x, y, w, h, slant } = TAB, r = 16;
  return `M${x + r},${y} H${x + w} L${x + w + slant},${y + h} H${x + r}`
       + ` A${r},${r} 0 0 1 ${x},${y + h - r} V${y + r} A${r},${r} 0 0 1 ${x + r},${y}Z`;
}

// A rounded polygon, stroked in its own fill with a round join. Cheaper and more
// robust than hand writing arc segments, and it is how the slider gets a taper
// without the corners going sharp.
function blob(points, fill, r) {
  const d = 'M' + points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L') + 'Z';
  return `<path d="${d}" fill="${fill}" stroke="${fill}" stroke-width="${2 * r}" `
       + `stroke-linejoin="round"/>`;
}

// Both rows CROSS the centre line, which is what interlocking is, and consecutive
// teeth overlap in x, which is what makes it one object. Round 6 had a 3 unit
// clearance here and its assert passed anyway, because the assert compared the
// pitch against the tooth HEIGHT rather than against its width.
function meshed() {
  const out = [];
  for (let i = 0, x = CLOSED.from; x + CLOSED.w <= CLOSED.to; i++, x = CLOSED.from + i * CLOSED.step) {
    const y = i % 2 ? MID - CLOSED.cross : MID + CLOSED.cross - CLOSED.h;
    out.push(`<rect x="${x}" y="${y}" width="${CLOSED.w}" height="${CLOSED.h}" `
      + `rx="${CLOSED.r}" fill="url(#steel)"/>`);
  }
  return out.join('');
}

function sliderPath() {
  const S = SLIDER, x = S.cx - S.w / 2, y = MID - S.h / 2;
  // Same feathered light the pull carries, so both parts of the assembly are lit by one
  // source. It had none at all after the mark was rebuilt, which is half of why it read
  // flat beside a front panel and a tab that both did.
  return `<rect x="${x}" y="${y}" width="${S.w}" height="${S.h}" rx="${S.r}" fill="url(#steel)"/>`
    + `<g clip-path="url(#sliderBody)"><rect x="${x}" y="${y}" width="${S.w}" height="26" `
    + `fill="url(#lift)"/></g>`
    + `<rect x="${S.cx - MOUNT.w / 2}" y="${MID - MOUNT.h / 2}" width="${MOUNT.w}" `
    + `height="${MOUNT.h}" rx="${MOUNT.r}" fill="url(#steelPlate)"/>`
    // The plate's own ramp separates it from the slider top and bottom but barely at its
    // ends, so it takes the lit edge too. Same instrument as the pull and the slider,
    // feathered for the same reason.
    + `<g clip-path="url(#mountBody)"><rect x="${S.cx - MOUNT.w / 2}" y="${MID - MOUNT.h / 2}" `
    + `width="${MOUNT.w}" height="14" fill="url(#lift)"/></g>`
;
}

// The slot is an ellipse in the FOLDER fill, not a real hole. It is honest only
// because the pull lies entirely inside the front panel and both share the same
// userSpaceOnUse ramp; move the pull one unit off the panel and it would paint
// accent onto the tile. Worth 1 px at 32 and 15 at 128, so it is a 128-and-up
// detail and it is not what stops the pull reading as a keyhole at small sizes.
function pullPath() {
  const H = HANGER, T = TAB2;
  const hanger = `<rect x="${PCX - H.w / 2}" y="${H.top}" width="${H.w}" height="${H.h}" `
    + `rx="${H.r}" fill="${HANG_FILL}"/>`;
  const tab = `<rect x="${PCX - T.w / 2}" y="${T.top}" width="${T.w}" height="${T.h}" `
    + `rx="${T.r}" fill="${TAB_FILL}"/>`;
  // The slot is drawn in the FOLDER fill, not cut out. Honest only because the tab lies
  // entirely on the front panel and both share the same userSpaceOnUse ramp; move the
  // tab one unit off the panel and it would paint accent onto the tile.
  const slot = `<rect x="${PCX - T.slot.w / 2}" y="${T.slot.top}" width="${T.slot.w}" `
    + `height="${T.slot.h}" rx="${T.slot.h / 2}" fill="url(#folder)"/>`;
  // Dimensionality, using the sheet's one lighting instrument and nothing else. The
  // slider and the front panel already carry a lit edge; the pull had none, so it read
  // as a flat sticker beside two parts that were not. Three edges, all #ffffff at 18%:
  //
  //   the tab's top,   because it stands proud of the panel
  //   the hanger's top, same reason, and it is what ties the two parts into one object
  //   the slot's floor, which is the one that does the real work. A hole in a flat
  //     shape is a hole in a flat shape; a hole with a lit lower lip has a THICKNESS,
  //     and thickness is the whole of what was missing.
  const T2 = TAB2;
  const lit = `<g clip-path="url(#tabBody)"><rect x="${PCX - T2.w / 2}" y="${T2.top}" `
    + `width="${T2.w}" height="34" fill="url(#lift)"/></g>`
    + `<g clip-path="url(#hangerBody)"><rect x="${PCX - H.w / 2}" y="${H.top}" `
    + `width="${H.w}" height="26" fill="url(#lift)"/></g>`;
  const lip = `<path d="M${PCX - T2.slot.w / 2 + 3},${T2.slot.top + T2.slot.h - 1} `
    + `a${T2.slot.w / 2 - 3},${T2.slot.h / 2 - 1} 0 0 0 ${T2.slot.w - 6},0" fill="none" `
    + `stroke="#ffffff" stroke-opacity="0.18" stroke-width="6" stroke-linecap="round"/>`;
  return hanger + tab + lit + slot + lip;
}

// Each guards the quantity it names. Round 6's did not: one compared a horizontal
// pitch against a vertical extent, one tested cross > 0 when the claim needs
// h > cross, and one forbade a thickness relation while checking two numbers from
// different axes. Rewriting them to measure what they said made two of them fail
// immediately on a drawing that had passed for three renders.
if (CLOSED.h <= CLOSED.cross)
  throw new Error('a row does not reach across the centre line, so nothing meshes');
if (CLOSED.w <= CLOSED.step)
  throw new Error(`closed teeth clear each other by ${CLOSED.step - CLOSED.w}, so the run `
    + 'is separate objects, not a chain');
if (FRONT.y <= BACK.y)
  throw new Error('the front panel does not stand in front of the back one');
// Guards the END, which is what it says. The old version compared the slider's LEFT edge
// against the run's START, so parking the slider at cx 400 passed all four asserts and
// wrote an icon with 334 units of bare seam to its right and no chain on them, which is
// the exact state the header calls nonsense.
// Guards the END, which is what it says. The old version compared the slider's LEFT edge
// against the run's START, so parking the slider at cx 400 passed all four asserts and
// wrote an icon with 334 units of bare seam to its right and no chain on them, the exact
// state the header calls nonsense. Measured from the stop, because the stop is what the
// run actually ends at.
const RUN_END = SLIDER.cx + SLIDER.w / 2;
if (RIGHT - RUN_END > 26)
  throw new Error(`${RIGHT - RUN_END} units of seam run past the slider with nothing on `
    + 'them, so the zip is not closed');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${GRADIENT.from}"/>
      <stop offset="1" stop-color="${GRADIENT.to}"/>
    </linearGradient>
    <!-- All userSpaceOnUse over the mark's own extent, TOP to BOTTOM. On the
         default objectBoundingBox every rect gets its own full ramp over its own
         box, so the two panels would be identically lit and the back would be a
         rectangle behind a rectangle. Sharing one ramp is what makes the front
         panel darker than the back: it is one light falling on two heights, not
         two invented colours, and the same reason the fifteen teeth are lit as
         one chain instead of twelve private suns. -->
    <linearGradient id="folder" gradientUnits="userSpaceOnUse"
                    x1="${LEFT}" y1="${TOP}" x2="${LEFT + 112}" y2="${BOTTOM}">
      <stop offset="0" stop-color="#ffd166"/>
      <stop offset="1" stop-color="#f0a93c"/>
    </linearGradient>
    <linearGradient id="slate" gradientUnits="userSpaceOnUse"
                    x1="${LEFT}" y1="${TOP}" x2="${LEFT + 112}" y2="${BOTTOM}">
      <stop offset="0" stop-color="#33333f"/>
      <stop offset="1" stop-color="#1b1b24"/>
    </linearGradient>
    <!-- steel is anchored to the CHAIN's own extent, not the folder's. On the shared
         folder vector the seam occupied only t 0.376 to 0.751, so the chain reached
         NEITHER stop and peaked at 84.5 percent lightness against 94.9 for every other
         icon's metal: the dimmest metal in the family by 10.4 points, and a surface used
         partially. Same DIRECTION, just re-anchored, so there is still one light. A thin
         horizontal object cannot span a ramp cut for a tall one, which is the same fault
         the film body had running straight down a 298 unit strip.

         It is VERTICAL and spans exactly the slider's height, which is the tallest steel
         in the mark, so the slider uses both stops and the teeth use the middle of them.
         A first attempt leaned it 26 units right over 96 down, meaning to echo the house
         direction; that made it effectively HORIZONTAL, because the chain runs 440 units
         across and only 56 down, so the projection was dominated by x and the run came out
         light at the left and clamped dark at the slider. Direction has to be judged
         against the object's own proportions, not copied from another surface's. -->
    <linearGradient id="steel" gradientUnits="userSpaceOnUse"
                    x1="${LEFT}" y1="${MID - SLIDER.h / 2}" x2="${LEFT}" y2="${MID + SLIDER.h / 2}">
      <stop offset="0" stop-color="#f2f4f8"/>
      <stop offset="1" stop-color="#9aa2b4"/>
    </linearGradient>
    <!-- Spans 70 percent of the plate's height, not all of it, so its top and bottom
         thirds CLAMP to the two stops rather than easing toward them. The plate then meets
         the slider at its full light value along its top edge and its full deep value along
         its bottom, which is where the separation has to happen. Both sheet stops, and
         nothing between them invented. -->
    <!-- object red, both stops, from the sheet. Only reachable from the bench. -->
    <linearGradient id="red" gradientUnits="userSpaceOnUse"
                    x1="${LEFT}" y1="${TOP}" x2="${LEFT + 112}" y2="${BOTTOM}">
      <stop offset="0" stop-color="#f45c62"/>
      <stop offset="1" stop-color="#e0384f"/>
    </linearGradient>
    <linearGradient id="steelPlate" gradientUnits="userSpaceOnUse"
                    x1="${LEFT}" y1="${MID - MOUNT.h * 0.35}" x2="${LEFT}" y2="${MID + MOUNT.h * 0.35}">
      <stop offset="0" stop-color="${PLATE[0]}"/>
      <stop offset="1" stop-color="${PLATE[1]}"/>
    </linearGradient>
    <!-- The lit edge, faded rather than a hard band. On the steel slider a hard 12
         unit band of #ffffff at 18% reads as a highlight, because steel is bright and
         the step is small against it. On the dark slate pull the same instrument at the
         tab's own corner radius, 24 units, read as a SEAM: a two tone band across the
         shape rather than light landing on its top edge. Same colour, same 18%, faded
         to nothing over the band's depth, which is what the family's other feathered
         edge does. -->
    <linearGradient id="lift" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.18"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <filter id="drop" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="12" stdDeviation="15" flood-color="#0b0910" flood-opacity="0.30"/>
    </filter>
    <clipPath id="folderBody">
      <path d="${tabPath()}"/>
      <rect x="${BACK.x}" y="${BACK.y}" width="${BACK.w}" height="${BACK.h}" rx="${BACK.r}"/>
    </clipPath>
    <clipPath id="mountBody">
      <rect x="${SLIDER.cx - MOUNT.w / 2}" y="${MID - MOUNT.h / 2}" width="${MOUNT.w}"
            height="${MOUNT.h}" rx="${MOUNT.r}"/>
    </clipPath>
    <clipPath id="sliderBody">
      <rect x="${SLIDER.cx - SLIDER.w / 2}" y="${MID - SLIDER.h / 2}" width="${SLIDER.w}"
            height="${SLIDER.h}" rx="${SLIDER.r}"/>
    </clipPath>
    <clipPath id="tabBody">
      <rect x="${PCX - TAB2.w / 2}" y="${TAB2.top}" width="${TAB2.w}" height="${TAB2.h}" rx="${TAB2.r}"/>
    </clipPath>
    <clipPath id="hangerBody">
      <rect x="${PCX - HANGER.w / 2}" y="${HANGER.top}" width="${HANGER.w}" height="${HANGER.h}" rx="${HANGER.r}"/>
    </clipPath>
    <clipPath id="backPanel">
      <rect x="${BACK.x}" y="${BACK.y}" width="${BACK.w}" height="${BACK.h}" rx="${BACK.r}"/>
    </clipPath>
  </defs>

  <path d="${squirclePath(CANVAS / 2, CANVAS / 2, ART / 2, N)}" fill="url(#bg)"/>

  <g filter="url(#drop)">
    <path d="${tabPath()}" fill="url(#folder)"/>
    <rect x="${BACK.x}" y="${BACK.y}" width="${BACK.w}" height="${BACK.h}" rx="${BACK.r}" fill="url(#folder)"/>
    <!-- The lit edge goes on the BACK panel's top, the folder's actual top edge. It was on
         the FRONT panel's top for three renders and rendered ZERO pixels: the front panel's
         top IS the seam, the seam is painted after it at MID +- 32, and the band was only
         FRONT.r = 30 deep, so it was covered entirely. Ablating it returned AE=0 against
         the shipped file. The condition is derivable, not a matter of looking: the band
         shows only if FRONT.r > SEAM.t, and it was 30 against 32. Meanwhile the folder is
         82 percent of this mark's ink and had no light direction anywhere in it. -->
    <g clip-path="url(#backPanel)">
      <rect x="${BACK.x}" y="${BACK.y}" width="${BACK.w}" height="${BACK.r}" fill="#ffffff" opacity="0.18"/>
    </g>

    <rect x="${FRONT.x}" y="${FRONT.y}" width="${FRONT.w}" height="${FRONT.h}" rx="${FRONT.r}" fill="url(#folder)"/>

    <g clip-path="url(#folderBody)">
      <rect x="${LEFT}" y="${MID - SEAM.t}" width="${RIGHT - LEFT}" height="${SEAM.t * 2}"
            fill="url(#slate)"/>
    </g>
    ${meshed()}
    ${sliderPath()}
    ${pullPath()}
  </g>
</svg>
`;

fs.writeFileSync(out, svg);
console.log(`build/icon.svg written, tile ${ART} inside ${CANVAS}, exponent ${N}`);
