'use strict';
process.env.KIT_NO_EXTERNAL = '1';   // never the person's real browser: the kit's guard records every external open instead
const { fitCheck } = require('../scripts/kit/window-test.cjs');   // before main: this is what puts the guard in

/*
 * BRIDGE, below, is the only per-tool part of this file. Everything else is
 * the shared conformance test and stays identical across the family, so a fix
 * found in one tool is a fix in all of them.
 *
 * Boots the real window offscreen and checks it renders.
 *
 *   env -u ELECTRON_RUN_AS_NODE electron test/window.test.cjs [screenshot.png]
 *
 * This layer exists for what nothing else catches, and every check below is
 * here because something got through without it: a policy that blocked its own
 * stylesheet, a preload that died silently because a sandboxed preload cannot
 * require a local file, a footer that quietly lost its credit, a window
 * background that drifted away from --bg and flashed the wrong color. It also
 * exercises the media scheme, because a protocol handler that will stream any
 * absolute path is a file read primitive dressed up as a convenience, and the
 * only proof it is not one is watching it refuse.
 */

const { app, BrowserWindow, session } = require('electron');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const fs = require('node:fs');

// Its own Electron profile for every run, removed on exit: a test that hangs
// cannot leave its language (localStorage) or anything else set for the next
// tool's test, and two runs at once never share a profile.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), path.basename(path.resolve(__dirname, '..')) + '-window-test-'));
app.setPath('userData', profile);
// Clean-up that never throws: on Windows the app can still hold a file it just wrote or read, and a
// throw here would stop the test with nothing to say why. What is left goes with the system's temp.
function removeQuietly(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (err) {
    // Said, not failed: it may mean the app still holds a file open, which is worth knowing.
    let left = [];
    try { left = fs.readdirSync(dir, { recursive: true }).slice(0, 5); } catch { /* gone after all */ }
    console.log('note: could not remove a test folder (' + err.code + '), left: ' + JSON.stringify(left));
  }
}
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* left for the system's temp clean-up */ } });

// The real handlers and the real window options, so this checks the window
// main actually builds rather than one written here to make the test pass.
// Set before main is required, so main registers its handlers but leaves the
// window to this test.
process.env.JUST_TEST_NO_WINDOW = '1';
const main = require('../src/main.cjs');
if (!require('electron').shell.openExternal.kitGuard) throw new Error('shell.openExternal is not guarded, so a click in this test could open the real browser (KIT_NO_EXTERNAL and the kit guard in scripts/kit/window-test.cjs)');
const { dress } = require('../src/kit/window.cjs');
main.registerHandlers();

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
// The screenshot path is the first plain argument after this script. Not
// argv[2]: on a Linux runner a switch such as --no-sandbox goes before the
// script, which would make argv[2] this file and the screenshot land on it.
const self = process.argv.findIndex((a) => a.endsWith('window.test.cjs'));
// No screenshot when this script's name is not on argv (a packaged app running
// the test as its main): argv[0] is then the app itself, and a picture written
// there would overwrite it (found on Windows and Linux, 11-24).
const shot = self >= 0 ? process.argv.slice(self + 1).find((a) => !a.startsWith('-')) : undefined;
// A folder for pictures of every settings tab at both sizes, when given as a
// second plain argument (the first is the one screenshot).
const shotsDir = self >= 0 ? process.argv.slice(self + 1).filter((a) => !a.startsWith('-'))[1] : undefined;
const problems = [];

/* === THE ONE PER-TOOL PART ===============================================
 * Every key the renderer is allowed to expect, and nothing else is promised.
 * The first five are the standard set and are in every tool. Just Zip's own
 * follow.
 *
 * This is checked in both directions on purpose. A key here and not on the
 * bridge is a renderer calling something that does not exist. A key on the
 * bridge and not here is surface nobody decided to expose.
 * ====================================================================== */
const BRIDGE = [
  'openSite', 'skillText', 'openHowItWorks', 'openLicences', 'revealFile', 'admitDropped', 'fileUrl',
  'pickFiles', 'pickArchive', 'pickFolder', 'lookAt', 'makeArchive', 'extractArchive', 'checkArchive',
  'cancel', 'onProgress',
  // The window's language (the kit's, kit/lang.cjs): main follows it, and a
  // wrong translation opens the tool's own issue page.
  'language', 'translationMistake', 'openSibling', 'reloadWindow',
  // Your turn in a flow (the kit's, kit/turn.cjs): an object of three functions.
  'turn',
];
// Not functions: the version (for the start screen) and whether this platform
// needs a Choose a folder button of its own.
const BRIDGE_VALUES = ['version', 'folderButton'];

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

/* --- checks that do not need a window ---------------------------------- */

function checkWindowOptions() {
  const opts = main.WINDOW_OPTIONS;
  const web = opts.webPreferences || {};
  // The page background is #12131a, and a window that does not match it
  // flashes the old color on launch and shows it around the content while
  // the window is being resized.
  if (String(opts.backgroundColor).toLowerCase() !== '#12131a') {
    problems.push(`window backgroundColor is ${opts.backgroundColor}, should be #12131a`);
  }
  if (web.contextIsolation !== true) problems.push('contextIsolation must be on');
  if (web.nodeIntegration) problems.push('nodeIntegration must be off');
  // The reason the media scheme exists at all. Turning this off to let a
  // local page read local files is not a shortcut, it is removing the wall.
  if (web.webSecurity === false) problems.push('webSecurity is disabled, which the media scheme exists to avoid');
  if (!web.preload) problems.push('no preload, so the page would have no bridge at all');
}

// The two halves of the same color, in two files, which is exactly how they
// came apart last time. Compared rather than assumed.
function checkBackgroundMatchesPalette() {
  // The palette is the kit's (kit/kit.css), not the tool's own stylesheet.
  const file = path.join(RENDERER, 'kit', 'kit.css');
  if (!fs.existsSync(file)) return problems.push('src/renderer/kit/kit.css is missing');
  const declared = (/--bg:\s*(#[0-9a-f]{3,8})/i.exec(fs.readFileSync(file, 'utf8')) || [])[1];
  if (!declared) return problems.push('kit.css does not declare --bg, so the house palette is not there');
  if (declared.toLowerCase() !== String(main.WINDOW_OPTIONS.backgroundColor).toLowerCase()) {
    problems.push(`--bg is ${declared} but the window opens ${main.WINDOW_OPTIONS.backgroundColor}, `
      + 'so the wrong color is painted before the page renders');
  }
}

function checkPolicy() {
  const file = path.join(RENDERER, 'index.html');
  if (!fs.existsSync(file)) return problems.push('src/renderer/index.html is missing');
  const html = fs.readFileSync(file, 'utf8');

  const meta = /<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i.exec(html);
  if (!meta) return problems.push('index.html has no Content-Security-Policy');
  // Matched on the quote it opened with, because a policy is full of the
  // other kind: "default-src 'none'" would otherwise be read as "default-src".
  const policy = (/content=(["'])([\s\S]*?)\1/i.exec(meta[0]) || [])[2] || '';

  if (/script-src[^;]*unsafe-(inline|eval)/i.test(policy)) {
    problems.push('the policy allows inline or eval scripts, which defeats it');
  }
  // No unsafe-inline for styles either. Every visual state has to be a class
  // or a custom property, which is what keeps style attributes out.
  if (/style-src[^;]*unsafe-inline/i.test(policy)) {
    problems.push("the policy allows unsafe-inline styles, so a style attribute would work and the rule would rot");
  }
  // If the page shows local files through the scheme, the policy has to say
  // so or they silently never load.
  const media = /media-src([^;]*)/i.exec(policy) || /default-src([^;]*)/i.exec(policy);
  if (!media || !media[1].includes(`${main.MEDIA_SCHEME}:`)) {
    problems.push(`the policy does not allow ${main.MEDIA_SCHEME}:, so local files will not play. `
      + `Add "media-src 'self' ${main.MEDIA_SCHEME}:;" to the meta in index.html`);
  }

  if (!fs.existsSync(path.join(RENDERER, 'licenses.html'))) {
    problems.push('licenses.html is missing, so the licences window would open on nothing');
  }
}

/* --- the media scheme --------------------------------------------------- */

async function checkMediaScheme() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'window-test-'));
  const picked = path.join(dir, 'picked.txt');
  fs.writeFileSync(picked, Buffer.from('0123456789'));
  const stranger = path.join(dir, 'not-picked.txt');
  fs.writeFileSync(stranger, Buffer.from('secret'));

  try {
    // Only what was chosen is servable, and this is the one place that grants
    // it. Nothing else in the app may add to that set. (The window shows no
    // media: names and sizes only. The scheme is kept registered and refusing,
    // and these checks are the proof it refuses.)
    main.allowMedia([picked]);

    const served = await session.defaultSession.fetch(main.mediaUrl(picked));
    if (served.status !== 200) problems.push(`a picked file was not served, got ${served.status}`);
    else if ((await served.text()) !== '0123456789') problems.push('the picked file came back wrong');

    // The refusals matter more than the successes. A path that was never
    // chosen, a file outside the working directory entirely, and the same
    // forbidden file reached through a traversal that normalises back to it.
    const forbidden = [
      stranger,
      '/etc/hosts',
      path.join(dir, '..', path.basename(dir), 'not-picked.txt'),
    ];
    for (const file of forbidden) {
      const refused = await session.defaultSession.fetch(main.mediaUrl(file));
      if (refused.status !== 403 && refused.status !== 404) {
        problems.push(`the media scheme served ${file} with ${refused.status}, which makes it a file read primitive`);
      }
    }
  } catch (err) {
    problems.push('media scheme: ' + err.message);
  } finally {
    removeQuietly(dir);
  }
}

/* --- the interface, driven the way a person drives it ------------------- */

/*
 * What a person does: a window with nothing in it, a folder dropped on it, the
 * archive made, the archive dropped and unpacked, a stop part way through.
 * Drops go through Chromium's own drop path (the same one a drag from Finder,
 * Explorer or a Linux file manager takes), so the paths come from the bridge
 * as they would for a person.
 */
async function checkTheWindow(win) {
  const engine = require('../src/engine.cjs');
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-window-')));
  const cdp = win.webContents.debugger;
  cdp.attach('1.3');
  const drop = async (paths) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test) => js(`(async () => { for (let i = 0; i < 300; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const seen = `const seen = (n) => !!n && !n.hidden && getComputedStyle(n).display !== 'none' && n.getClientRects().length > 0;`;
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const text = (sel) => js(`(${q(sel)} || {}).textContent`);
  const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map((f) => f.split(path.sep).join('/')).sort() : []);

  try {
    // Before anything is in: the start screen and nothing else.
    // A pre-release build says so beside its coming version (decided 2026-11-20).
    const pkgVersion = require('../package.json').version;
    const versionLabel = /-/.test(pkgVersion) ? `${pkgVersion.split('-')[0]} (pre-release)` : pkgVersion;
    const first = await js(`(() => { ${seen} return {
      name: ${q('#start h1')}.firstChild.textContent,
      version: ${q('#start .k-version')}.textContent,
      say: ${q('#start .k-zone-say')}.textContent,
      choose: ${q('#choose-files')}.textContent,
      archive: ${q('#choose-archive')}.textContent,
      folder: ${q('#choose-folder')} ? ${q('#choose-folder')}.textContent : null,
      zone: seen(${q('#start .k-zone')}),
      make: seen(document.getElementById('make-panel')),
      open: seen(document.getElementById('open-panel')),
      run: seen(document.getElementById('run')) && document.getElementById('run').dataset.state !== 'idle',
      row: seen(${q('#start .k-file')}),
    }; })()`);
    if (first.name !== 'Just Zip' || first.version !== versionLabel) problems.push(`the start screen's name and version are wrong: ${first.name} / ${first.version}`);
    if (!first.zone || first.make || first.open || first.run || first.row) problems.push('before anything is in, only the start screen should show: ' + JSON.stringify(first));
    if (first.say !== 'Drop files, a folder or an archive here') problems.push('the drop line is wrong: ' + first.say);
    if (first.choose !== 'Choose files' || first.archive !== 'Open an archive') problems.push(`the start buttons are wrong: ${first.choose} / ${first.archive}`);
    // Windows and Linux cannot pick files and folders in one window, so there
    // the start screen has Choose a folder; a Mac's picker takes either.
    if (process.platform === 'darwin' ? first.folder !== null : first.folder !== 'Choose a folder') problems.push(`Choose a folder on ${process.platform}: ${first.folder}`);

    // A file held over the window shows the drag veil, and says what it takes.
    await cdp.sendCommand('Input.dispatchDragEvent', { type: 'dragEnter', x: 360, y: 300, data: { items: [], files: [base], dragOperationsMask: 1 } });
    const veil = await js(`(() => { ${seen} return { shown: seen(${q('.k-veil')}), text: (${q('.k-veil')} || {}).textContent }; })()`);
    await cdp.sendCommand('Input.dispatchDragEvent', { type: 'dragCancel', x: 0, y: 0, data: { items: [], files: [base], dragOperationsMask: 1 } });
    if (!veil.shown || veil.text !== 'Drop files, a folder or an archive') problems.push('the drag veil should show, and say a folder can be dropped: ' + JSON.stringify(veil));

    // A real folder dropped on the window: it comes in whole, with its name
    // and what is in it on the file row, and the make panel.
    const folder = path.join(base, 'Dropped folder');
    fs.mkdirSync(path.join(folder, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'a.txt'), 'a'.repeat(5000));
    fs.writeFileSync(path.join(folder, 'nested', 'b.txt'), 'b');
    fs.writeFileSync(path.join(folder, '.DS_Store'), 'junk');
    await drop([folder]);
    await until(`document.getElementById('start').classList.contains('landed')`);
    const landed = await js(`(() => { ${seen} return {
      name: ${q('#start .k-file-name')}.textContent,
      facts: ${q('#start .k-file-facts')}.textContent,
      make: seen(document.getElementById('make-panel')),
      open: seen(document.getElementById('open-panel')),
      zone: seen(${q('#start .k-zone')}),
      note: document.getElementById('make-note').textContent,
      junk: document.getElementById('make-notes').textContent,
      go: seen(document.getElementById('make-go')) && !document.getElementById('make-go').disabled,
    }; })()`);
    if (landed.name !== 'Dropped folder' || !/^2 files, \d(\.\d)? KB$/.test(landed.facts)) problems.push(`a folder dropped on the window did not come in: ${landed.name} / ${landed.facts}`);
    if (!landed.make || landed.open || landed.zone || !landed.go) problems.push('with a folder in, the make panel and its button should show and the drop zone give way: ' + JSON.stringify(landed));
    if (landed.note !== 'It will be written beside them as Dropped folder.zip.') problems.push('the estimate line is wrong: ' + landed.note);
    if (!/^1 file left out as junk: Dropped folder\/\.DS_Store\.$/.test(landed.junk)) problems.push('the junk line is wrong: ' + landed.junk);

    // A short window (an 800x600 screen leaves about 520 for the page): with a
    // folder in, the main button stays in view (decided 2026-11-20).
    {
      const was = win.getContentSize();
      const least = win.getMinimumSize();
      win.setMinimumSize(320, 320);
      win.setContentSize(720, 520);
      await new Promise((r) => setTimeout(r, 300));
      const small = await js(`(() => {
        const app = document.getElementById('app');
        const b = document.getElementById('make-go').getBoundingClientRect();
        const box = app.getBoundingClientRect();
        return { bottom: Math.round(b.bottom), top: Math.round(b.top), view: Math.round(Math.min(innerHeight, box.bottom)) };
      })()`);
      win.setMinimumSize(...least);
      win.setContentSize(...was);
      await new Promise((r) => setTimeout(r, 300));
      if (small.bottom > small.view || small.top < 0) problems.push('in a short window Make the archive is out of view: ' + JSON.stringify(small));
    }

    // The archive, made: beside the folder, the folder untouched, the junk out.
    await js(`document.getElementById('make-go').click()`);
    const madeOk = await until(`document.getElementById('run').dataset.state === 'done'`);
    const made = await js(`(() => ({
      title: ${q('#run .k-run-done-title')}.textContent,
      where: ${q('#run .k-run-done-where')}.textContent,
      reveal: document.getElementById('reveal').textContent,
    }))()`);
    if (!madeOk) problems.push('the archive was not made: ' + await text('#run .k-error'));
    if (made.title !== 'Archive made: Dropped folder.zip') problems.push('the made line is wrong: ' + made.title);
    if (made.where !== `Written to ${path.join(base, 'Dropped folder.zip')}`) problems.push('where the archive went is wrong: ' + made.where);
    if (made.reveal !== 'Show me the file') problems.push('the reveal button should say Show me the file: ' + made.reveal);
    const entries = (await engine.readArchive(path.join(base, 'Dropped folder.zip'))).entries.map((e) => e.name).sort();
    if (!entries.includes('Dropped folder/a.txt') || !entries.includes('Dropped folder/nested/b.txt') || entries.some((n) => /DS_Store/.test(n))) problems.push('the archive holds the wrong things: ' + entries.join(', '));
    if (list(folder).join(',') !== '.DS_Store,a.txt,nested,nested/b.txt') problems.push('the folder itself was changed: ' + list(folder).join(', '));

    // Start again goes back to the drop zone with nothing else showing.
    await js(`document.getElementById('again').click()`);
    const reset = await js(`(() => { ${seen} return seen(${q('#start .k-zone')}) && !seen(document.getElementById('make-panel')) && document.getElementById('run').dataset.state === 'idle'; })()`);
    if (!reset) problems.push('Start again should go back to the drop zone with nothing else showing');

    // The archive dropped back on the window opens: what is inside, then
    // unpacked into a new folder beside it.
    await drop([path.join(base, 'Dropped folder.zip')]);
    await until(`document.getElementById('start').classList.contains('landed')`);
    const opened = await js(`(() => { ${seen} return {
      name: ${q('#start .k-file-name')}.textContent,
      facts: ${q('#start .k-file-facts')}.textContent,
      make: seen(document.getElementById('make-panel')),
      open: seen(document.getElementById('open-panel')),
      rows: [...document.querySelectorAll('#open-listing .k-row-name')].map((n) => n.textContent),
    }; })()`);
    if (opened.name !== 'Dropped folder.zip' || !/^2 files, .* once unpacked, from .*$/.test(opened.facts)) problems.push(`an archive dropped on the window did not open: ${opened.name} / ${opened.facts}`);
    if (!opened.open || opened.make) problems.push('with an archive in, the open panel should show and the make panel not');
    if (opened.rows.join(',') !== 'Dropped folder/,Dropped folder/nested/,Dropped folder/a.txt,Dropped folder/nested/b.txt') problems.push('the listing is wrong: ' + opened.rows.join(', '));
    await js(`document.getElementById('open-go').click()`);
    const openedOk = await until(`document.getElementById('run').dataset.state === 'done'`);
    const out = await js(`(() => ({
      title: ${q('#run .k-run-done-title')}.textContent,
      reveal: document.getElementById('reveal').textContent,
    }))()`);
    if (!openedOk) problems.push('the archive was not unpacked: ' + await text('#run .k-error'));
    if (!/^Unpacked: .+$/.test(out.title) || out.reveal !== 'Show me the folder') problems.push('the unpacked card is wrong: ' + JSON.stringify(out));
    const unpacked = list(base).filter((f) => f !== 'Dropped folder' && !f.startsWith('Dropped folder/') && f !== 'Dropped folder.zip');
    if (!unpacked.some((f) => /\/a\.txt$/.test(f))) problems.push('nothing was unpacked beside the archive: ' + list(base).join(', '));

    // Something named like an archive that is not one: the reason goes under
    // the drop zone, and nothing else comes in.
    await js(`document.getElementById('again').click()`);
    fs.writeFileSync(path.join(base, 'broken.zip'), 'this is not a zip file');
    await drop([path.join(base, 'broken.zip')]);
    await until(`document.querySelector('#start .k-error').textContent !== ''`);
    const broken = await js(`(() => { ${seen} return { error: ${q('#start .k-error')}.textContent, zone: seen(${q('#start .k-zone')}), open: seen(document.getElementById('open-panel')), make: seen(document.getElementById('make-panel')) }; })()`);
    if (!/^broken\.zip cannot be opened: /.test(broken.error) || !broken.zone || broken.open || broken.make) problems.push('a broken archive should be said under the drop zone: ' + JSON.stringify(broken));

    // Stop part way: a folder big enough to still be going when Cancel is
    // pressed. The settings come back as they were and no half-written
    // archive is left beside it.
    const big = path.join(base, 'Big one');
    fs.mkdirSync(big);
    const noise = crypto.randomBytes(1 << 20);
    const fd = fs.openSync(path.join(big, 'noise.bin'), 'w');
    for (let i = 0; i < 160; i++) fs.writeSync(fd, noise);
    fs.closeSync(fd);
    await drop([big]);
    await until(`document.getElementById('start').classList.contains('landed')`);
    await js(`document.getElementById('make-go').click()`);
    await until(`document.getElementById('run').dataset.state === 'working'`);
    await new Promise((r) => setTimeout(r, 300));
    const before = await js(`document.getElementById('run').dataset.state`);
    await js(`document.getElementById('cancel').click()`);
    const stoppedOk = await until(`document.getElementById('run').dataset.state === 'idle'`);
    const after = await js(`(() => { ${seen} return { go: !document.getElementById('make-go').disabled, make: seen(document.getElementById('make-panel')), error: seen(${q('#run .k-run-failed')}) }; })()`);
    if (before !== 'working') problems.push('the big folder had already finished before Cancel: ' + before);
    if (!stoppedOk || !after.go || !after.make || after.error) problems.push('Cancel should put the settings back with no error: ' + JSON.stringify(after));
    if (list(base).some((f) => /^Big one\.zip/.test(f))) problems.push('a stopped archive was left behind: ' + list(base).join(', '));
  } catch (err) {
    problems.push('driving the window: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* already detached */ }
    removeQuietly(base);
  }
}


/* --- the settings fit, as one panel or in tabs, in every state ------------------------------ */

/*
 * With a file in, every setting and the main button are in view at the size the
 * window opens at and at its smallest height (as one plain panel where they
 * all fit, in tabs where they do not), and the same while the run is working,
 * done and failed. The run's card sits under the main button, wholly in view
 * once a real run has ended, and is never a tab. Measured for a folder to zip, an archive to unpack (with a long
 * listing, which scrolls on purpose) and a tar.
 */
async function checkFit(win) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-fit-')));
  const cdp = win.webContents.debugger;
  cdp.attach('1.3');
  const drop = async (paths) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test) => js(`(async () => { for (let i = 0; i < 300; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const { WINDOW_OPTIONS } = main;
  const sizes = [[WINDOW_OPTIONS.width, WINDOW_OPTIONS.height], [WINDOW_OPTIONS.width, WINDOW_OPTIONS.minHeight]];
  const again = async () => { await js(`document.getElementById('again').click()`); await wait(100); };
  const landed = (name) => until(`document.getElementById('start').classList.contains('landed') && document.querySelector('#start .k-file-name').textContent === ${JSON.stringify(name)}`);
  const pictures = async (label) => {
    if (!shotsDir) return;
    fs.mkdirSync(shotsDir, { recursive: true });
    const original = win.getContentSize();
    for (const [w, h] of sizes) {
      win.setContentSize(w, h);
      await wait(300);
      const ids = await js(`[...document.querySelectorAll('.k-settings-tabs [role=tab]')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.id)`);
      // One plain panel where the tabs are hidden: one picture of it.
      for (const id of ids.length ? ids : [null]) {
        if (id) { await js(`document.getElementById(${JSON.stringify(id)}).click()`); await wait(200); }
        fs.writeFileSync(path.join(shotsDir, `${label}-${w}x${h}${id ? '-' + id : '-plain'}.png`), (await win.webContents.capturePage()).toPNG());
      }
    }
    win.setContentSize(...original);
    await wait(300);
  };
  // The room left under the main button at each size, for the report.
  const room = async () => {
    const out = [];
    for (const [w, h] of sizes) { win.setContentSize(w, h); await wait(300); out.push(h + ': ' + await roomNow()); }
    win.setContentSize(...sizes[0]);
    await wait(300);
    return out.join(', ');
  };
  const roomNow = () => js(`(() => { const b = [...document.querySelectorAll('.btn-primary')].filter((e) => e.getBoundingClientRect().width > 0)[0]; return b ? Math.round(innerHeight - b.getBoundingClientRect().bottom) : null; })()`);

  // The run part's own states, driven the way the kit's tools drive theirs.
  const states = (mode) => [
    ['working', mode === 'open'
      ? `run.working({ what: 'Unpacking the archive', count: '45%', fraction: 0.45, file: 'a-long-folder-name/with/a/deeper/path/and-a-file-name.txt' })`
      : `run.working({ what: 'Making the archive', count: '45%', fraction: 0.45, file: 'photos/holiday/IMG_0001.jpg' })`],
    ['done', `run.done({ title: 'Archive made, but 2 things were left out: Holiday photos.zip', detail: '312 files went in, and the archive is 41.2 MB', where: 'Written to /tmp/Holiday photos.zip', reveal: true, revealLabel: 'Show me the file', tone: 'over' }); fillNotes(document.getElementById('done-notes'), ['2 left out: it is a link. alias, shortcut.', 'IMG_0002.jpg: the name has a colon, which Windows cannot take.', 'Written with zip64, because it is past one of the old limits.']); document.getElementById('done-notes').querySelectorAll('li').forEach((li) => li.classList.add('warn'))`],
    ['failed', `run.reset(); run.failed('The folder it was writing to is gone, so the archive could not be finished.')`],
  ];

  // At the opening size a utility tool's settings are one plain panel: the row
  // is hidden and every panel shows. The Mac must also have room to spare for
  // Linux's larger type (the test box just has to fit).
  const plain = async (which, panels) => {
    const [w, h] = sizes[0];
    win.setContentSize(w, h);
    await wait(300);
    const state = await js(`(() => { const row = document.getElementById('${which}-tabs'); const vis = (id) => document.getElementById(id).getBoundingClientRect().height > 0; return { rowHidden: row.hidden || row.getBoundingClientRect().height === 0, panels: ${JSON.stringify(panels)}.map(vis) }; })()`);
    const out = [];
    if (!state.rowHidden || state.panels.some((v) => !v)) out.push(`${which}: at ${w}x${h} the settings should be one plain panel, the tabs hidden: ${JSON.stringify(state)}`);
    if (process.platform === 'darwin') {
      const spare = await roomNow();
      if (spare < 90) out.push(`${which}: only ${spare}px spare under the main button at ${w}x${h}, 90 wanted for Linux's type`);
    }
    return out;
  };
  // A real run, then the card is under the main button and wholly in view
  // (the tool scrolled it there), with no run tab, at each size.
  const ended = async (label, target, panel, button, folderMake) => {
    const out = [];
    for (const [w, h] of sizes) {
      await again();
      win.setContentSize(w, h);
      await wait(300);
      await drop([target]);
      await landed(path.basename(target));
      await js(`document.getElementById('${button}').click()`);
      if (!await until(`document.getElementById('run').dataset.state === 'done'`)) { out.push(`${label} ${w}x${h}: the run did not finish`); continue; }
      await wait(900);
      const seen = await js(`(() => { const c = document.querySelector('#run .k-run-card, #run .k-run-done') || document.getElementById('run'); const r = c.getBoundingClientRect(); const b = document.getElementById('${button}').getBoundingClientRect(); const t = document.querySelector('#run .k-run-done-title').getBoundingClientRect(); const fine = [...document.querySelectorAll('#run button')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.getBoundingClientRect().bottom); return { runTop: Math.round(r.top), titleTop: Math.round(t.top), buttonBottom: Math.round(b.bottom), lowest: Math.round(Math.max(...fine, r.bottom)), view: innerHeight, tab: !!document.querySelector('[data-value="k-run"], [id$="-k-run"]') }; })()`);
      if (seen.tab) out.push(`${label} ${w}x${h}: the run is a tab`);
      if (seen.runTop < seen.buttonBottom - 1) out.push(`${label} ${w}x${h}: the done card is not under the main button: ${JSON.stringify(seen)}`);
      if (seen.titleTop < 0 || seen.lowest > seen.view + 1) out.push(`${label} ${w}x${h}: the done card is not wholly in view: ${JSON.stringify(seen)}`);
      out.push(...(await fitCheck(win, [[w, h]])).map((p) => `${label} done: ${p}`));
      if (shotsDir) { fs.mkdirSync(shotsDir, { recursive: true }); fs.writeFileSync(path.join(shotsDir, `${label}-done-${w}x${h}.png`), (await win.webContents.capturePage()).toPNG()); }
    }
    win.setContentSize(...sizes[0]);
    await wait(300);
    return out;
  };

  try {
    const folder = path.join(base, 'Fit folder');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'a.txt'), 'a'.repeat(5000));
    fs.writeFileSync(path.join(folder, '.DS_Store'), 'junk');
    // Names Windows cannot take make the fullest What goes in line (Windows
    // itself refuses to make one, so there the line is a little shorter).
    if (process.platform !== 'win32') fs.writeFileSync(path.join(folder, 'what?.txt'), 'b');
    await again();
    await drop([folder]);
    await landed('Fit folder');
    const makeTabs = await js(`[...document.querySelectorAll('#make-tabs [role=tab]')].map((b) => b.dataset.value).join()`);
    if (makeTabs !== 'level,what') problems.push('the make settings should be two tabs, level and what: ' + makeTabs);
    problems.push(...(await plain('make', ['make-panel-level', 'make-panel-what'])));
    problems.push(...(await fitCheck(win, sizes)).map((p) => 'make: ' + p));
    console.log('room under Make the archive (window height: px): ' + (await room()));
    await pictures('make');
    for (const [state, code] of states('make')) {
      await js(`(() => { ${code} })()`);
      await wait(200);
      if (await js(`!!document.querySelector('[data-value="k-run"], [id$="-k-run"]')`)) problems.push(`make ${state}: the run should not be a tab`);
      problems.push(...(await fitCheck(win, sizes)).map((p) => `make ${state}: ${p}`));
      await pictures('make-' + state);
    }
    await js(`run.reset()`);
    await wait(200);
    problems.push(...(await ended('make-folder', folder, 'make-panel', 'make-go')));
    await again();

    // Junk alone on a short window: nothing can go in, Make is greyed, and
    // the tab that says why opens by itself, not left behind Compression.
    const junkOnly = path.join(base, 'Junk only');
    fs.mkdirSync(junkOnly);
    fs.writeFileSync(path.join(junkOnly, '.DS_Store'), 'junk');
    win.setContentSize(...sizes[1]);
    await wait(300);
    await drop([path.join(junkOnly, '.DS_Store')]);
    await landed('.DS_Store');
    await until(`document.getElementById('make-go').disabled`);
    await wait(300);
    const why = await js(`(() => { const r = document.getElementById('make-notes').getBoundingClientRect(); return { split: !!document.querySelector('#make-tabs [role=tab]') && document.querySelector('#make-tabs').getBoundingClientRect().height > 0, shown: r.height > 0, text: document.getElementById('make-notes').textContent }; })()`);
    if (!why.shown) problems.push('a folder of junk alone on a short window: the reason Make is greyed is in a closed tab (' + JSON.stringify(why) + ')');
    win.setContentSize(...sizes[0]);
    await wait(300);
    await again();

    // An archive to unpack, long enough that its listing scrolls.
    const entries = Array.from({ length: 40 }, (_, i) => ({ name: `docs/part-${i + 1}.txt`, data: 'x'.repeat(100 + i) }));
    miniZip(path.join(base, 'Fit archive.zip'), entries);
    await drop([path.join(base, 'Fit archive.zip')]);
    await landed('Fit archive.zip');
    const openTabs = await js(`[...document.querySelectorAll('#open-tabs [role=tab]')].map((b) => b.dataset.value).join()`);
    if (openTabs !== 'inside,unpacking') problems.push('the unpack settings should be two tabs, inside and unpacking: ' + openTabs);
    problems.push(...(await plain('open', ['open-panel-inside', 'open-panel-unpacking'])));
    problems.push(...(await fitCheck(win, sizes)).map((p) => 'open: ' + p));
    console.log('room under Unpack it (window height: px): ' + (await room()));
    await pictures('open');
    for (const [state, code] of states('open')) {
      await js(`(() => { ${code} })()`);
      await wait(200);
      if (await js(`!!document.querySelector('[data-value="k-run"], [id$="-k-run"]')`)) problems.push(`open ${state}: the run should not be a tab`);
      problems.push(...(await fitCheck(win, sizes)).map((p) => `open ${state}: ${p}`));
      await pictures('open-' + state);
    }
    await js(`run.reset()`);
    await wait(200);
    problems.push(...(await ended('unpack', path.join(base, 'Fit archive.zip'), 'open-panel', 'open-go')));
    await again();
  } catch (err) {
    problems.push('measuring the fit: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* already detached */ }
    removeQuietly(base);
  }
}

/* --- the done screens, the open screen's marks, and the messages ----------- */

// A zip written by hand, for the files the tool itself will never write: an
// entry flagged as password protected, an entry that climbs out of the folder.
function miniZip(file, entries) {
  const zlib = require('node:zlib');
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.from(e.data || '');
    const flags = e.encrypted ? 1 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(zlib.crc32(data), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.concat([local, name, data]);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8);
    c.writeUInt16LE(0, 10); c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(zlib.crc32(data), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([c, name]));
    parts.push(entry);
    offset += entry.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...parts, dir, end]));
}

async function checkDoneScreens(win) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-done-')));
  const cdp = win.webContents.debugger;
  cdp.attach('1.3');
  const drop = async (paths) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test, tries = 300) => js(`(async () => { for (let i = 0; i < ${tries}; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const seen = `const seen = (n) => !!n && !n.hidden && getComputedStyle(n).display !== 'none' && n.getClientRects().length > 0;`;
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const again = async () => { await js(`document.getElementById('again').click()`); await new Promise((r) => setTimeout(r, 100)); };
  const landed = (name) => until(`document.getElementById('start').classList.contains('landed') && (${JSON.stringify(name)} === undefined || document.querySelector('#start .k-file-name').textContent === ${JSON.stringify(name)})`);
  const done = () => until(`document.getElementById('run').dataset.state === 'done'`);
  const card = () => js(`(() => { ${seen} return {
    title: ${q('#run .k-run-done-title')}.textContent,
    detail: ${q('#run .k-run-done-detail')}.textContent,
    where: ${q('#run .k-run-done-where')}.textContent,
    reveal: seen(document.getElementById('reveal')),
    makeGo: seen(document.getElementById('make-go')) && !document.getElementById('make-go').disabled,
    openGo: seen(document.getElementById('open-go')) && !document.getElementById('open-go').disabled,
    makePanel: seen(document.getElementById('make-panel')),
    openPanel: seen(document.getElementById('open-panel')),
    notes: [...document.querySelectorAll('#done-notes li')].map((n) => n.textContent),
  }; })()`);
  const rough = /EACCES|EPERM|ENOENT|ENOTDIR|incorrect header|unexpected end of file|Z_DATA|Z_BUF|zlib|errno|\.part-/i;
  try {
    // 1. A zip whose every entry is password protected: the open screen marks
    // them and says what Unpack will do; unpacking says nothing was unpacked,
    // offers no folder, and leaves no empty one behind.
    miniZip(path.join(base, 'locked.zip'), [{ name: 'a.txt', data: 'one', encrypted: true }, { name: 'b.txt', data: 'two', encrypted: true }]);
    await again();
    await drop([path.join(base, 'locked.zip')]);
    await landed('locked.zip');
    const marks = await js(`(() => ({
      rows: [...document.querySelectorAll('#open-listing li')].map((n) => ({ refused: n.classList.contains('refused'), text: n.textContent })),
      notes: [...document.querySelectorAll('#open-notes li')].map((n) => n.textContent).join(' | '),
      cut: [...document.querySelectorAll('#open-listing .why')].some((n) => n.scrollWidth > n.clientWidth + 1),
    }))()`);
    if (marks.rows.length !== 2 || marks.rows.some((r) => !r.refused || !/password/i.test(r.text))) problems.push('the open screen should mark each password protected entry: ' + JSON.stringify(marks.rows));
    if (!/a\.txt/.test(marks.notes) || !/will be left out/.test(marks.notes)) problems.push('before Unpack the open screen should say which entries will be left out: ' + marks.notes);
    if (marks.cut) problems.push('the reason an entry is refused is cut off');
    await js(`document.getElementById('open-go').click()`);
    await done();
    const locked = await card();
    if (!/^Nothing was unpacked/.test(locked.title)) problems.push('an unpack that wrote nothing should say so in its title: ' + locked.title);
    if (locked.reveal || locked.where) problems.push('an unpack that wrote nothing should offer no folder: ' + JSON.stringify(locked));
    if (locked.makeGo || locked.openGo) problems.push('after a result the Make and Unpack buttons must not stay live: ' + JSON.stringify(locked));
    if (!locked.notes.some((n) => /a\.txt/.test(n))) problems.push('the left out entries are not named: ' + locked.notes.join(' | '));
    if (fs.existsSync(path.join(base, 'locked'))) problems.push('an unpack that wrote nothing left an empty folder behind');
    await again();

    // 2. An entry that climbs out of the folder: refused, said in full beside
    // the entry, and the title says it was partly done.
    miniZip(path.join(base, 'slip.zip'), [{ name: 'good.txt', data: 'fine' }, { name: '../escape.txt', data: 'bad' }]);
    await drop([path.join(base, 'slip.zip')]);
    await landed('slip.zip');
    const slip = await js(`(() => ({ why: [...document.querySelectorAll('#open-listing .why')].map((n) => n.textContent), cut: [...document.querySelectorAll('#open-listing .why')].some((n) => n.scrollWidth > n.clientWidth + 1) }))()`);
    if (slip.why.length !== 1 || !/folder/.test(slip.why[0]) || slip.cut) problems.push('the refusal reason for ../escape.txt should be there in full: ' + JSON.stringify(slip));
    await js(`document.getElementById('open-go').click()`);
    await done();
    const slipped = await card();
    if (!/^Unpacked, but 1 thing was left out/.test(slipped.title)) problems.push('a partly unpacked archive should say so in its title: ' + slipped.title);
    if (!slipped.reveal || !/Unpacked into/.test(slipped.where)) problems.push('a partly unpacked archive still has a folder to show: ' + JSON.stringify(slipped));
    if (fs.existsSync(path.join(base, '..', 'escape.txt'))) problems.push('escape.txt was written outside the folder');
    await again();

    // A tar with no end marker is said before Unpack; a download mark that could not be put on, after it.
    const engine = require('../src/engine.cjs');
    const extract = engine.extract;
    const block = (name, body) => {
      const head = Buffer.alloc(512);
      head.write(name); head.write('0000644\0', 100); head.write(body.length.toString(8).padStart(11, '0') + '\0', 124); head.write('        ', 148); head.write('0', 156);
      head.write(head.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
      return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
    };
    const small = block('one.txt', Buffer.from('one'));
    for (const [name, end, says] of [['whole.tar', Buffer.alloc(1024), false], ['no-end.tar', Buffer.alloc(0), true]]) {
      fs.writeFileSync(path.join(base, name), Buffer.concat([small, end]));
      await drop([path.join(base, name)]);
      await landed(name);
      const said = await js(`document.getElementById('open-notes').textContent`);
      if (/no end marker/.test(said) !== says) problems.push(`${name}: the missing end marker should ${says ? '' : 'not '}be said: ${said}`);
      engine.extract = async (...args) => ({ ...(await extract(...args)), unmarked: says });
      await js(`document.getElementById('open-go').click()`);
      await done();
      engine.extract = extract;
      const notes = (await card()).notes.join(' ');
      // After the run the card is a warning and says why, not plain success.
      const warned = await js(`document.querySelector('#run .k-run-done').classList.contains('over')`);
      if (warned !== says || /no end marker/.test(notes) !== says) problems.push(`${name}: after unpacking, over=${warned} and the card says: ${notes}`);
      if (/marked as downloaded/.test(notes) !== says) problems.push(`${name}: the download mark should ${says ? '' : 'not '}be said: ${notes}`);
      await again();
    }

    // Stopped part way through an unpack: the finished files are kept, and it says how many and where.
    fs.writeFileSync(path.join(base, 'long.tar'), Buffer.concat([small, ...Array.from({ length: 40 }, (_, i) => block(`big${i}.bin`, crypto.randomBytes(8 << 20))), Buffer.alloc(1024)]));
    await drop([path.join(base, 'long.tar')]);
    await landed('long.tar');
    let pressed = false;
    engine.extract = (file, into, o) => extract(file, into, { ...o, onProgress: (at) => {
      if (/^big3/.test(at.entry) && !pressed) { pressed = true; js(`document.getElementById('cancel').click()`); }
      o.onProgress(at);
    } });
    await js(`document.getElementById('open-go').click()`);
    await until(`document.getElementById('stopped-note').textContent !== '' || document.getElementById('run').dataset.state === 'done'`);
    engine.extract = extract;
    const kept = fs.existsSync(path.join(base, 'long')) ? fs.readdirSync(path.join(base, 'long')).length : 0;
    const half = await js(`({ note: document.getElementById('stopped-note').textContent, next: document.getElementById('open-destination').textContent })`);
    if (kept < 2 || half.note !== `Stopped. ${kept} files were saved in long.`) problems.push(`a stopped unpack should say what was kept (${kept} files): ${half.note}`);
    if (!/called long 2\./.test(half.next)) problems.push('after a stop the next folder has another name: ' + half.next);
    await again();

    // 3. Making: what will be left out is said before Make; after it, the
    // title says it was partly done, how many files went in, and Make is off.
    if (process.platform !== 'win32' && process.getuid && process.getuid() !== 0) {
      const mixed = path.join(base, 'mixed');
      fs.mkdirSync(mixed);
      fs.writeFileSync(path.join(mixed, 'fine.txt'), 'x'.repeat(2000));
      fs.writeFileSync(path.join(mixed, 'secret.txt'), 'y');
      fs.chmodSync(path.join(mixed, 'secret.txt'), 0);
      await drop([mixed]);
      await landed('mixed');
      const before = await js(`document.getElementById('make-notes').textContent`);
      if (!/will be left out/.test(before) || !/secret\.txt/.test(before)) problems.push('a file that cannot be read should be said before Make: ' + before);
      await js(`document.getElementById('make-go').click()`);
      await done();
      const made = await card();
      if (!/^Archive made, but 1 thing was left out: mixed\.zip$/.test(made.title)) problems.push('a partly made archive should say so in its title: ' + made.title);
      if (!/^1 file went in/.test(made.detail)) problems.push('the make done screen should say how many files went in: ' + made.detail);
      if (made.makeGo) problems.push('Make must not be live after the archive is made: ' + JSON.stringify(made));
      if (rough.test(made.notes.join(' '))) problems.push('raw system text in the left out notes: ' + made.notes.join(' | '));
      fs.chmodSync(path.join(mixed, 'secret.txt'), 0o600);
      await again();
      // Everything unreadable: said before, and Make is not offered.
      fs.chmodSync(path.join(mixed, 'fine.txt'), 0);
      fs.chmodSync(path.join(mixed, 'secret.txt'), 0);
      await drop([path.join(mixed, 'fine.txt'), path.join(mixed, 'secret.txt')]);
      await landed('2 things');
      const none = await js(`(() => ({ text: document.getElementById('make-notes').textContent, go: !document.getElementById('make-go').disabled }))()`);
      if (none.go || !/Nothing here can be put/.test(none.text)) problems.push('with nothing readable Make should be off and say why: ' + JSON.stringify(none));
      fs.chmodSync(path.join(mixed, 'fine.txt'), 0o600);
      fs.chmodSync(path.join(mixed, 'secret.txt'), 0o600);
      await again();
    }

    // 4. Not archives, in plain words.
    const zlib = require('node:zlib');
    fs.writeFileSync(path.join(base, 'fake.tar.gz'), 'this is a web page, not an archive');
    const whole = zlib.gzipSync(crypto.randomBytes(40000));
    fs.writeFileSync(path.join(base, 'cut.tar.gz'), whole.subarray(0, 20000));
    fs.writeFileSync(path.join(base, 'empty.zip'), '');
    for (const name of ['fake.tar.gz', 'cut.tar.gz', 'empty.zip']) {
      await drop([path.join(base, name)]);
      await until(`document.querySelector('#start .k-error').textContent !== ''`);
      const said = await js(`document.querySelector('#start .k-error').textContent`);
      if (rough.test(said) || !said.startsWith(name + ' cannot be opened: ')) problems.push(`${name} should be refused in plain words: ${said}`);
      await again();
    }

    // 5. Two drops in quick succession: the later one is what shows, even
    // when the earlier one is the slower answer.
    const lots = path.join(base, 'lots');
    fs.mkdirSync(lots);
    for (let i = 0; i < 1500; i++) {
      const sub = path.join(lots, 'd' + (i % 50));
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, 'f' + i + '.txt'), 'x');
    }
    fs.writeFileSync(path.join(base, 'quick.txt'), 'quick');
    await drop([lots]);
    await drop([path.join(base, 'quick.txt')]);
    await new Promise((r) => setTimeout(r, 2500));
    const last = await js(`document.querySelector('#start .k-file-name') && document.querySelector('#start .k-file-name').textContent`);
    if (last !== 'quick.txt') problems.push('the later drop should be what shows, not the slower earlier one: ' + last);
    await again();

    // 6. Stop says it stopped.
    const big = path.join(base, 'Big one');
    fs.mkdirSync(big);
    const noise = crypto.randomBytes(1 << 20);
    const fd = fs.openSync(path.join(big, 'noise.bin'), 'w');
    for (let i = 0; i < 160; i++) fs.writeSync(fd, noise);
    fs.closeSync(fd);
    await drop([big]);
    await landed('Big one');
    await js(`document.getElementById('make-go').click()`);
    await until(`document.getElementById('run').dataset.state === 'working'`);
    await new Promise((r) => setTimeout(r, 300));
    await js(`document.getElementById('cancel').click()`);
    await until(`document.getElementById('run').dataset.state === 'idle'`);
    const stopped = await js(`document.getElementById('stopped-note').textContent`);
    if (!/^Stopped\. Nothing half made was left behind\.$/.test(stopped)) problems.push('Stop should say it stopped and left nothing half made: ' + JSON.stringify(stopped));
    await again();
    if (await js(`document.getElementById('stopped-note').textContent`) !== '') problems.push('the stop note should go when the person starts again');
  } catch (err) {
    problems.push('done screens: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* already detached */ }
    removeQuietly(base);
  }
}

/* --- the boxes change what is said before the run ------------------------ */

async function checkBoxes(win) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-boxes-')));
  const cdp = win.webContents.debugger;
  cdp.attach('1.3');
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (test) => { for (let i = 0; i < 100; i++) { if (await js(`!!(${test})`)) return true; await wait(50); } return false; };
  const drop = async (...paths) => {
    await js(`document.getElementById('again').click()`);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
    await until(`document.getElementById('start').classList.contains('landed')`);
  };
  const tick = (id) => js(`document.getElementById(${JSON.stringify(id)}).click()`);
  const make = () => js(`({ facts: document.querySelector('#start .k-file-facts').textContent, notes: document.getElementById('make-notes').textContent, off: document.getElementById('make-go').disabled })`);
  const open = () => js(`document.getElementById('open-notes').textContent`);
  const engine = require('../src/engine.cjs');
  const scan = engine.scan;
  try {
    const mixed = path.join(base, 'mixed');
    fs.mkdirSync(mixed);
    fs.writeFileSync(path.join(mixed, 'a.txt'), 'aaa');
    fs.writeFileSync(path.join(mixed, '.DS_Store'), 'j');

    // A lone junk file can be packed once it is kept.
    await drop(path.join(mixed, '.DS_Store'));
    let now = await make();
    if (!now.off || !/^0 files/.test(now.facts)) problems.push('boxes: a lone .DS_Store: ' + JSON.stringify(now));
    await tick('keep-junk');
    await until(`!document.getElementById('make-go').disabled`);
    now = await make();
    if (now.off || !/^1 file,/.test(now.facts) || now.notes !== '') problems.push('boxes: keep ticked on a lone .DS_Store: ' + JSON.stringify(now));
    await tick('keep-junk');
    await until(`document.getElementById('make-go').disabled`);
    if (!(await make()).off) problems.push('boxes: keep unticked again should turn Make off');

    // Chosen with the box already ticked, the window says so from the start.
    await tick('keep-junk');
    await drop(mixed);
    now = await make();
    if (!/^2 files,/.test(now.facts) || now.notes !== '') problems.push('boxes: chosen with keep ticked: ' + JSON.stringify(now));
    await tick('keep-junk');

    // Ticking and unticking reads a folder once for each answer, and the slow older answer does not win.
    let reads = 0;
    engine.scan = async (paths, o) => { reads++; if (o && o.keepJunk) await wait(600); return scan(paths, o); };
    await drop(mixed);
    await tick('keep-junk');
    await wait(50);
    await tick('keep-junk');
    await wait(900);
    now = await make();
    if (!/^1 file,/.test(now.facts) || !/left out as junk/.test(now.notes)) problems.push('boxes: a slow older answer was shown: ' + JSON.stringify(now));
    await tick('keep-junk');
    await until(`/^2 files,/.test(document.querySelector('#start .k-file-facts').textContent)`);
    await tick('keep-junk');
    await until(`/^1 file,/.test(document.querySelector('#start .k-file-facts').textContent)`);
    if (reads !== 2) problems.push(`boxes: the folder was read ${reads} times for two answers`);
    engine.scan = scan;

    // Names Windows refuses: renamed, said before the run. (Windows cannot make such a file.)
    if (process.platform !== 'win32') {
      const names = path.join(base, 'names');
      fs.mkdirSync(names);
      fs.writeFileSync(path.join(names, 'what?.txt'), 'b');
      await drop(names);
      if (!/Windows will refuse this name/.test((await make()).notes)) problems.push('boxes: the refused name is not said: ' + (await make()).notes);
      await tick('portable');
      await until(`/renamed to/.test(document.getElementById('make-notes').textContent)`);
      now = await make();
      if (!/names\/what\?\.txt: renamed to names\/what_\.txt/.test(now.notes) || /refuse/.test(now.notes)) problems.push('boxes: rename ticked: ' + now.notes);
      await tick('portable');
    }

    // More names than four: the finished card says there are more, after a make and after an unpack.
    const more = () => js(`[...document.querySelectorAll('#done-notes li')].map((n) => n.textContent)`);
    if (process.platform !== 'win32') {
      const six = path.join(base, 'six');
      fs.mkdirSync(six);
      for (let i = 1; i <= 6; i++) fs.writeFileSync(path.join(six, `what? ${i}.txt`), 'b');
      await drop(six);
      await js(`document.getElementById('make-go').click()`);
      await until(`document.getElementById('run').dataset.state === 'done'`);
      const said = await more();
      if (said.length !== 5 || said[4] !== 'And 2 more names like that.') problems.push('after a make with six refused names: ' + JSON.stringify(said));
    }
    // An unpack renames names only on Windows, so the card is handed such a result.
    await js(`renderDone('open', { name: 'six', path: '/six', files: 6, directories: 0, bytes: 6, folderMade: true, skipped: [], warnings: Array.from({ length: 6 }, (_, i) => ({ name: 'n' + i, detail: 'renamed' })) })`);
    const after = await more();
    if (after.length !== 5 || after[4] !== 'And 2 more names like that.') problems.push('after an unpack with six renamed names: ' + JSON.stringify(after));

    // Two names that differ only in capitals: the second is marked and counted before Unpack.
    if (['darwin', 'win32'].includes(process.platform)) {
      miniZip(path.join(base, 'caps.zip'), [{ name: 'a.txt', data: 'one' }, { name: 'A.TXT', data: 'two' }]);
      await drop(path.join(base, 'caps.zip'));
      const rows = await js(`[...document.querySelectorAll('#open-listing li')].map((n) => n.classList.contains('refused'))`);
      if (rows.join() !== 'false,true' || !/1 will be left out: .*a\.txt\. A\.TXT\./.test(await open())) problems.push('names differing in capitals: ' + JSON.stringify(rows) + ' ' + await open());
    }

    // An entry past the 500 the listing shows is still counted in what will be left out.
    miniZip(path.join(base, 'long.zip'), [...Array.from({ length: 501 }, (_, i) => ({ name: `f${i}`, data: 'x' })), { name: 'locked.txt', data: 'x', encrypted: true }]);
    await drop(path.join(base, 'long.zip'));
    if (!/1 will be left out: .*locked\.txt\./.test(await open())) problems.push('an entry left out past the listed ones is not said: ' + await open());

    // Unpacking: with junk kept, nothing is said to be left behind.
    miniZip(path.join(base, 'junk.zip'), [{ name: 'a.txt', data: 'one' }, { name: '.DS_Store', data: 'j' }]);
    await drop(path.join(base, 'junk.zip'));
    if (!/left behind/.test(await open())) problems.push('boxes: the junk note is missing');
    await tick('keep-junk-out');
    await until(`!/left behind/.test(document.getElementById('open-notes').textContent)`);
    if (/left behind|left out/.test(await open())) problems.push('boxes: keep ticked when unpacking: ' + await open());
    await tick('keep-junk-out');
    await until(`/left behind/.test(document.getElementById('open-notes').textContent)`);
    if (!/left behind/.test(await open())) problems.push('boxes: keep unticked again when unpacking: ' + await open());
    await js(`document.getElementById('again').click()`);
  } catch (err) {
    problems.push('boxes: ' + (err && err.stack || err));
  } finally {
    engine.scan = scan;
    try { cdp.detach(); } catch (e) { /* already detached */ }
    removeQuietly(base);
  }
}

/* --- Check it: is the archive whole --------------------------------------- */

async function checkTheCheck(win) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-check-')));
  const cdp = win.webContents.debugger;
  cdp.attach('1.3');
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (test) => { for (let i = 0; i < 200; i++) { if (await js(`!!(${test})`)) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
  const drop = async (file) => {
    await js(`document.getElementById('again').click()`);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [file], dragOperationsMask: 1 } });
    }
    await until(`document.getElementById('start').classList.contains('landed')`);
  };
  const run = async (file) => {
    await drop(path.join(base, file));
    await js(`document.getElementById('check-go').click()`);
    await until(`['done', 'failed'].includes(document.getElementById('run').dataset.state)`);
    return js(`(() => { const q = (s) => (document.querySelector(s) || {}).textContent || ''; return {
      state: document.getElementById('run').dataset.state,
      title: q('#run .k-run-done-title'), detail: q('#run .k-run-done-detail'), failed: q('#run .k-error'),
      over: !!document.querySelector('#run .k-run-done.over'),
      reveal: document.getElementById('reveal').getClientRects().length > 0,
      notes: [...document.querySelectorAll('#done-notes li')].map((n) => n.textContent),
      unpack: !document.getElementById('open-go').disabled,
    }; })()`);
  };
  const expect = (name, got, want) => {
    for (const [key, value] of Object.entries(want)) {
      const ok = value instanceof RegExp ? value.test(Array.isArray(got[key]) ? got[key].join(' | ') : got[key]) : got[key] === value;
      if (!ok) problems.push(`check ${name}: ${key} is ${JSON.stringify(got[key])}`);
    }
  };
  const engine = require('../src/engine.cjs');
  const verify = engine.verify;
  try {
    const two = [{ name: 'a.txt', data: 'alpha' }, { name: 'b.txt', data: 'beta' }];
    miniZip(path.join(base, 'whole.zip'), two);
    const bytes = fs.readFileSync(path.join(base, 'whole.zip'));
    bytes[bytes.indexOf('alpha')] ^= 1;
    fs.writeFileSync(path.join(base, 'bad.zip'), bytes);
    miniZip(path.join(base, 'many.zip'), Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, data: 'x', encrypted: true })));
    miniZip(path.join(base, 'part.zip'), [two[0], { name: 'locked.txt', data: 'x', encrypted: true }]);
    miniZip(path.join(base, 'none.zip'), []);
    const block = Buffer.alloc(512);
    block.write('one.txt'); block.write('0000644\0', 100); block.write('00000000000\0', 124); block.write('        ', 148); block.write('0', 156);
    block.write(block.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    fs.writeFileSync(path.join(base, 'whole.tar'), Buffer.concat([block, Buffer.alloc(1024)]));
    fs.writeFileSync(path.join(base, 'noend.tar'), block);

    // A newline after the end of a good .tar.gz is left alone.
    fs.writeFileSync(path.join(base, 'tail.tar.gz'), Buffer.concat([require('node:zlib').gzipSync(Buffer.concat([block, Buffer.alloc(1024)])), Buffer.from('\n')]));
    expect('a .tar.gz with a stray newline', await run('tail.tar.gz'), { state: 'done', title: 'Read to the end: tail.tar.gz', over: false });
    // A sparse tar is refused as it comes in, by name, with nothing offered.
    const sparse = Buffer.from(block);
    sparse.write('S', 156);
    sparse.write('        ', 148);
    sparse.write(sparse.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    fs.writeFileSync(path.join(base, 'sparse.tar'), Buffer.concat([sparse, Buffer.alloc(1024)]));
    await js(`document.getElementById('again').click()`);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [path.join(base, 'sparse.tar')], dragOperationsMask: 1 } });
    }
    await until(`document.querySelector('#start .k-error').textContent !== ''`);
    const refused = await js(`document.querySelector('#start .k-error').textContent`);
    if (refused !== 'sparse.tar cannot be opened: this archive stores one.txt with its empty stretches left out, which this does not unpack. Use tar itself.') problems.push('a sparse tar: ' + refused);

    const before = fs.readdirSync(base).sort().join();
    let got = await run('whole.zip');
    expect('a whole zip', got, { state: 'done', title: 'Whole: whole.zip', detail: '2 entries, every one matching its checksum.', over: false, reveal: false, unpack: true });
    expect('a damaged zip', await run('bad.zip'), { title: 'Damaged: bad.zip', detail: '1 of 2 entries is not what the archive says it is.', over: true, reveal: false, notes: /^a\.txt: the contents do not match/ });
    expect('a partly readable zip', await run('part.zip'), { title: 'Not all of it could be checked: part.zip', detail: /1 entry matched its checksum\. This does not say the archive is intact\./, over: true, notes: /locked\.txt: this entry is password protected/ });
    expect('many unread entries', await run('many.zip'), { detail: /^Nothing was read\./, over: true, notes: /And 3 more names like that\.$/ });
    expect('an empty zip', await run('none.zip'), { title: 'Nothing in it to read: none.zip', over: false });
    expect('a whole tar', await run('whole.tar'), { title: 'Read to the end: whole.tar', detail: /1 entry was read to the end, though a tar stores no checksum to compare\./, over: false });
    expect('a tar with no end marker', await run('noend.tar'), { over: true, notes: /This tar has no end marker/ });
    if (fs.readdirSync(base).sort().join() !== before) problems.push('check wrote something: ' + fs.readdirSync(base).join(', '));

    // Unpack it works straight after, without choosing the archive again.
    await run('whole.zip');
    await js(`document.getElementById('open-go').click()`);
    await until(`/^Unpacked/.test((document.querySelector('#run .k-run-done-title') || {}).textContent)`);
    if (!fs.existsSync(path.join(base, 'whole', 'a.txt'))) problems.push('check: Unpack it after a check did not unpack');

    // A file cut short is damaged, in the engine's words.
    fs.writeFileSync(path.join(base, 'cut.tar'), Buffer.concat([block.subarray(0, 512)]).subarray(0, 300));
    await drop(path.join(base, 'whole.tar'));
    fs.writeFileSync(path.join(base, 'whole.tar'), Buffer.concat([block, Buffer.alloc(100, 1)]));
    await js(`document.getElementById('check-go').click()`);
    await until(`document.getElementById('run').dataset.state === 'failed'`);
    const failed = await js(`document.querySelector('#run .k-error').textContent`);
    if (!/ends partway/.test(failed)) problems.push('check: a tar cut after it was opened: ' + failed);

    // Cancel stops it, and it says so.
    engine.verify = (file, o) => verify(file, { ...o, onProgress: () => {} }).then(() => new Promise((resolve, reject) => {
      const wait = setInterval(() => { if (o.ctl.cancelled) { clearInterval(wait); reject(new Error('cancelled')); } }, 20);
    }));
    await drop(path.join(base, 'whole.zip'));
    await js(`document.getElementById('check-go').click()`);
    await until(`document.getElementById('run').dataset.state === 'working'`);
    await js(`document.getElementById('cancel').click()`);
    await until(`document.getElementById('run').dataset.state === 'idle'`);
    const stopped = await js(`document.getElementById('stopped-note').textContent`);
    if (stopped !== 'Stopped.') problems.push('check: a stopped check says ' + JSON.stringify(stopped));
    await js(`document.getElementById('again').click()`);

    // An archive being made and stopped after that says what a stopped make says.
    // Cancel comes while the files are still being read: nothing may be written after it.
    const { scan } = engine;
    engine.scan = async (...a) => { const found = await scan(...a); await new Promise((r) => setTimeout(r, 1500)); return found; };
    try {
      const loose = path.join(base, 'loose.txt');
      fs.writeFileSync(loose, 'hello');
      await drop(loose);
      await until(`(() => { const go = document.getElementById('make-go'); return !go.disabled && go.getBoundingClientRect().height > 0; })()`);   // read and ready first
      await js(`document.getElementById('make-go').click()`);
      await until(`document.getElementById('run').dataset.state === 'working'`);
      await js(`document.getElementById('cancel').click()`);
      await until(`document.getElementById('run').dataset.state === 'idle' && document.getElementById('stopped-note').textContent !== ''`);
      const note = await js(`document.getElementById('stopped-note').textContent`);
      if (note !== 'Stopped. Nothing half made was left behind.') problems.push('a make stopped after a check says ' + JSON.stringify(note));
    } finally { engine.scan = scan; }
    if (fs.readdirSync(base).some((f) => /^loose.*\.zip$/.test(f))) problems.push('a make stopped while it was still reading made the archive anyway');
    await js(`document.getElementById('again').click()`);
  } catch (err) {
    problems.push('check: ' + (err && err.stack || err));
  } finally {
    engine.verify = verify;
    try { cdp.detach(); } catch (e) { /* already detached */ }
    removeQuietly(base);
  }
}

/* --- the language, picked through the footer ----------------------------- */

/*
 * The footer's menu reloads the page in the language picked. Main refuses
 * every navigation the page starts, so a reload the page asks for itself is
 * refused too and the window stays in English; the kit has main reload the
 * window instead. A person who has just finished something and switches
 * language also must not lose where it went.
 */
/* --- your turn in a flow (CONTRACT.md section 13) ------------------------ */

/*
 * The belt opens the window with --belt-turn <handoff.json>. Drives the real
 * window the way a flow does: a handoff that is not understood leaves the
 * start screen alone; a good one loads the files as if dropped and shows the
 * bar; the archive, or the folder an archive unpacks into, lands in the flow's
 * folder with nothing beside the originals; Done writes the done file (whole,
 * outputs only in the folder) and Skip writes skipped.
 */
async function checkYourTurn(win) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-turn-')));
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (code, ms = 20000) => { for (let n = 0; n < ms / 100; n++) { try { if (await js(code)) return true; } catch (e) { /* between loads */ } await wait(100); } return false; };
  const belt = main.turn();
  const run = path.join(root, 'run');
  const inDir = path.join(root, 'in');
  const handoff = (n, files, extra = {}) => {
    const work = path.join(run, `turn-${n}`);
    fs.mkdirSync(work, { recursive: true });
    const h = { schema: 'ponderdev.turn/1', flow: 'Hand over', step: n, of: 3, tool: 'justzip', files, address: null, args: [],
      workDir: work, done: path.join(run, `turn-${n}.done.json`), rest: [{ tool: 'justsort', mode: 'auto' }], ...extra };
    const file = path.join(run, `turn-${n}.json`);
    fs.writeFileSync(file, JSON.stringify(h));
    return { h, file };
  };
  const bar = () => js(`(() => { const b = document.querySelector('.k-turn'); if (!b || b.hidden) return null;
    return { where: b.querySelector('.k-turn-where').textContent, next: b.querySelector('.k-turn-next').textContent,
      done: b.querySelector('.k-turn-done').disabled, actions: !b.querySelector('.k-turn-actions').hidden,
      high: Math.round(b.getBoundingClientRect().height) }; })()`);
  const open = async () => { await win.loadFile(path.join(RENDERER, 'index.html')); await wait(700); };
  const landed = () => until(`document.getElementById('start').classList.contains('landed')`);
  const finish = async (h, label) => {
    await js(`document.querySelector('.k-turn-done').click()`);
    await until(`/carries on/.test(document.querySelector('.k-turn-next').textContent)`);
    if (!fs.existsSync(h.done)) { problems.push(`turn: Done wrote no done file (${label})`); return null; }
    return JSON.parse(fs.readFileSync(h.done, 'utf8'));
  };
  try {
    fs.mkdirSync(path.join(inDir, 'Notes'), { recursive: true });
    fs.writeFileSync(path.join(inDir, 'Notes', 'a.txt'), 'first');
    fs.writeFileSync(path.join(inDir, 'b.txt'), 'second');
    miniZip(path.join(inDir, 'Parcel.zip'), [{ name: 'inside/one.txt', data: 'one' }, { name: 'inside/two.txt', data: 'two' }]);
    const original = fs.readdirSync(inDir).sort().join();
    const files = [path.join(inDir, 'Notes'), path.join(inDir, 'b.txt')];

    // 1. A handoff that is not understood: the app starts as it always did.
    const bad = handoff(1, files, { schema: 'ponderdev.turn/9' });
    if (belt.take(['app', '--belt-turn', bad.file])) problems.push('turn: a handoff with another schema was taken');
    if (belt.take(['app', '--belt-turn', path.join(run, 'nothing.json')])) problems.push('turn: a handoff that is not there was taken');
    if (belt.take(['app', '--belt-turn'])) problems.push('turn: a flag with no file was taken');
    await open();
    if (await bar()) problems.push('turn: a handoff that was not understood still showed the bar');
    if (!(await js(`!document.getElementById('start').classList.contains('landed')`))) problems.push('turn: a handoff that was not understood did not leave the start screen');
    if (belt.outputFor('x.zip')) problems.push('turn: a handoff that was not understood still offered a folder');

    // 2. Files to put in an archive: loaded as if dropped, the archive lands in the flow's folder.
    const a = handoff(2, files);
    if (!belt.take(['app', '--belt-turn', a.file])) problems.push('turn: a good handoff was refused');
    await open();
    if (!(await landed())) problems.push('turn: the handed files did not load');
    let b = await bar();
    if (!b || b.where !== 'Step 2 of 3 in Hand over' || !/^Next: Just Sort/.test(b.next)) problems.push('turn: the bar says ' + JSON.stringify(b));
    if (b && (!b.done || !b.actions)) problems.push('turn: Done was awake before there was a result: ' + JSON.stringify(b));
    if (b && b.high > 40) problems.push('turn: the bar is ' + b.high + ' pixels tall, it should be one slim strip');
    {
      const { WINDOW_OPTIONS } = main;
      const sizes = [[WINDOW_OPTIONS.width, WINDOW_OPTIONS.height], [WINDOW_OPTIONS.minWidth, WINDOW_OPTIONS.minHeight]];
      for (const p of await fitCheck(win, sizes)) problems.push(`fit in a flow: ${p}`);
    }
    await js(`document.getElementById('make-go').click()`);
    if (!(await until(`document.getElementById('run').dataset.state === 'done'`))) problems.push('turn: the archive was not made');
    const made = fs.readdirSync(a.h.workDir);
    if (made.length !== 1 || !/\.zip$/.test(made[0])) problems.push('turn: the flow\'s folder holds ' + JSON.stringify(made));
    if (fs.readdirSync(inDir).sort().join() !== original) problems.push('turn: something was written beside the originals: ' + fs.readdirSync(inDir).join());
    b = await bar();
    if (!b || b.done) problems.push('turn: Done did not wake up after the archive: ' + JSON.stringify(b));
    if (fs.existsSync(a.h.done)) problems.push('turn: the done file was written before Done was pressed');
    const o = await finish(a.h, 'make');
    if (o && (o.schema !== 'ponderdev.turn-done/1' || o.status !== 'done' || o.outputs.length !== 1 || o.outputs[0] !== path.join(a.h.workDir, made[0]))) problems.push('turn: the done file says ' + JSON.stringify(o));
    if (fs.readdirSync(run).some((f) => f.endsWith('.tmp'))) problems.push('turn: a .tmp file was left by the done file');
    if (belt.active) problems.push('turn: the turn is still open after Done');

    // 3. An archive to unpack: the folder comes out in the flow's folder.
    const c = handoff(3, [path.join(inDir, 'Parcel.zip')]);
    if (!belt.take(['app', '--belt-turn', c.file])) problems.push('turn: the archive handoff was refused');
    await open();
    if (!(await landed())) problems.push('turn: the handed archive did not load');
    await js(`document.getElementById('check-go').click()`);
    await until(`document.getElementById('run').dataset.state === 'done'`);
    if (!(await bar()).done) problems.push('turn: a check woke Done, and a check makes nothing');
    if (fs.readdirSync(c.h.workDir).length) problems.push('turn: a check left something in the flow\'s folder');
    await js(`run.reset()`);
    await js(`document.getElementById('open-go').click()`);
    if (!(await until(`document.getElementById('run').dataset.state === 'done'`))) problems.push('turn: the archive was not unpacked');
    const out = fs.readdirSync(c.h.workDir);
    if (out.length !== 1 || !fs.statSync(path.join(c.h.workDir, out[0])).isDirectory()) problems.push('turn: the flow\'s folder holds ' + JSON.stringify(out) + ' after unpacking');
    if (fs.readdirSync(inDir).sort().join() !== original) problems.push('turn: unpacking wrote beside the archive: ' + fs.readdirSync(inDir).join());
    const o2 = await finish(c.h, 'unpack');
    if (o2 && (o2.status !== 'done' || o2.outputs.length !== 1 || o2.outputs[0] !== path.join(c.h.workDir, out[0]))) problems.push('turn: the unpack done file says ' + JSON.stringify(o2));

    // 4. Skip: no result, nothing carried.
    const d = handoff(4, files, { step: 3 });
    if (!belt.take(['app', '--belt-turn', d.file])) problems.push('turn: the skip handoff was refused');
    await open();
    b = await bar();
    if (!b || b.where !== 'Step 3 of 3 in Hand over') problems.push('turn: the last bar says ' + JSON.stringify(b));
    await js(`document.querySelector('.k-turn-skip').click()`);
    await until(`/carries on/.test(document.querySelector('.k-turn-next').textContent)`);
    const sk = fs.existsSync(d.h.done) ? JSON.parse(fs.readFileSync(d.h.done, 'utf8')) : null;
    if (!sk || sk.status !== 'skipped' || sk.outputs.length) problems.push('turn: Skip wrote ' + JSON.stringify(sk));
    if (fs.readdirSync(d.h.workDir).length) problems.push('turn: a skipped step left files in the flow\'s folder');
  } catch (err) {
    problems.push('turn: ' + err.message);
  } finally {
    if (!win.isDestroyed()) { await win.loadFile(path.join(RENDERER, 'index.html')); await wait(500); }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function checkLanguageSwitch(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  // One look per call, from outside the page: a loop inside the page is lost with it when main reloads the window.
  const until = async (test) => {
    for (let i = 0; i < 100; i++) {
      try { if (await js(`(() => { try { return !!(${test}); } catch (e) { return false; } })()`)) return true; } catch (e) { /* page between loads */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  const pick = async (code) => {
    await js(`document.getElementById('language').click()`);
    await js(`document.querySelector('.k-menu [data-value="${code}"]').click()`);
  };
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-lang-')));
  try {
    const es = require('../src/renderer/strings.js').es   // every sentence the window says, the kit's shared ones too;
    const spanish = es['Choose files'];
    await js(`document.getElementById('again').click()`);
    await js(`window.localStorage.clear()`);
    await pick('es');
    const changed = await until(`document.getElementById('choose-files').textContent === ${JSON.stringify(spanish)}`);
    if (!changed) return problems.push('picking Español in the footer did not change the window: it still says ' + JSON.stringify(await js(`document.getElementById('choose-files').textContent`)));
    const lang = await js(`document.documentElement.lang`);
    if (lang !== 'es') problems.push('the page language after the switch is ' + lang);

    // Done, then switch: where the archive went is still on the screen.
    fs.writeFileSync(path.join(base, 'note.txt'), 'hello');
    main.allowMedia([path.join(base, 'note.txt')]);
    const cdp = win.webContents.debugger;
    cdp.attach('1.3');
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [path.join(base, 'note.txt')], dragOperationsMask: 1 } });
    }
    cdp.detach();
    await until(`document.getElementById('start').classList.contains('landed')`);
    await js(`document.getElementById('make-go').click()`);
    if (!await until(`document.getElementById('run').dataset.state === 'done'`)) return problems.push('the language check could not make an archive to switch language on');
    const where = await js(`document.querySelector('#run .k-run-done-where').textContent`);
    await pick('de');
    await until(`document.documentElement.lang === 'de'`);
    // The switch reloads the window, which puts the result back once it has looked at the files
    // again; the line exists while idle too, so wait for the done state itself.
    await until(`document.getElementById('run').dataset.state === 'done' && !!(document.querySelector('#run .k-run-done-where') || {}).textContent`);
    const kept = await js(`(() => ({ state: document.getElementById('run').dataset.state, where: (document.querySelector('#run .k-run-done-where') || {}).textContent, reveal: document.getElementById('reveal').textContent }))()`);
    if (kept.state !== 'done' || !kept.where || !kept.where.includes(path.join(base, 'note.zip'))) {
      problems.push('switching language on the done screen dropped where the archive went: ' + JSON.stringify(kept) + ' (was ' + where + ')');
    }
    // A check's result is kept too.
    await js(`document.getElementById('again').click()`);
    miniZip(path.join(base, 'kept.zip'), [{ name: 'a.txt', data: 'one' }]);
    main.allowMedia([path.join(base, 'kept.zip')]);
    const cdp3 = win.webContents.debugger;
    cdp3.attach('1.3');
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp3.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [path.join(base, 'kept.zip')], dragOperationsMask: 1 } });
    }
    cdp3.detach();
    await until(`document.getElementById('start').classList.contains('landed')`);
    await js(`document.getElementById('check-go').click()`);
    await until(`document.getElementById('run').dataset.state === 'done'`);
    await pick('es');
    await until(`document.documentElement.lang === 'es'`);
    await until(`document.getElementById('run').dataset.state === 'done' && !!(document.querySelector('#run .k-run-done-title') || {}).textContent`);
    const checked = await js(`(() => ({ title: (document.querySelector('#run .k-run-done-title') || {}).textContent, reveal: document.getElementById('reveal').getClientRects().length > 0 }))()`);
    if (!/kept\.zip/.test(checked.title || '') || checked.reveal) problems.push('switching language after a check: ' + JSON.stringify(checked));
    await pick('de');
    await until(`document.documentElement.lang === 'de'`);

    await js(`document.getElementById('again').click()`);
    fs.writeFileSync(path.join(base, 'sized.txt'), 'z'.repeat(1500));
    const cdp2 = win.webContents.debugger;
    cdp2.attach('1.3');
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp2.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [path.join(base, 'sized.txt')], dragOperationsMask: 1 } });
    }
    cdp2.detach();
    await until(`document.querySelector('#start .k-file-name') && document.querySelector('#start .k-file-name').textContent === 'sized.txt'`);
    const facts = await js(`document.querySelector('#start .k-file-facts').textContent`);
    if (!/1,5 /.test(facts) || /1\.5/.test(facts)) problems.push('in German a size should read 1,5, not 1.5: ' + facts);
    // Choices on the make screen survive a switch: a reset 'Rename anything Windows cannot take'
    // would make a different archive with no sign anything changed.
    await js(`(() => { for (const id of ['keep-junk', 'portable']) { const b = document.getElementById(id); b.checked = true; b.dispatchEvent(new Event('change', { bubbles: true })); } })()`);
    await pick('fr');
    await until(`document.documentElement.lang === 'fr'`);
    await until(`document.querySelector('#start .k-file-name') && document.querySelector('#start .k-file-name').textContent === 'sized.txt'`);
    const boxes = await js(`({ junk: document.getElementById('keep-junk').checked, portable: document.getElementById('portable').checked })`);
    if (!boxes.junk || !boxes.portable) problems.push('switching language on the make screen undid the ticked options: ' + JSON.stringify(boxes));
    // Put it back, so nothing after this runs in German.
    await js(`window.localStorage.clear()`);
  } catch (err) {
    problems.push('language switch: ' + (err && err.stack || err));
  } finally {
    removeQuietly(base);
  }
}

/* --- the window --------------------------------------------------------- */

app.whenReady().then(async () => {
  main.serveMedia();

  checkWindowOptions();
  checkBackgroundMatchesPalette();
  checkPolicy();
  await checkMediaScheme();

  const win = new BrowserWindow({
    ...main.WINDOW_OPTIONS,
    show: false,
    webPreferences: { ...main.WINDOW_OPTIONS.webPreferences, offscreen: true },
  });
  // The kit's frame, as main gives every window (the kit check makes sure it does).
  dress(win);

  if (win.getBackgroundColor().toLowerCase() !== '#12131a') {
    problems.push(`the window came up ${win.getBackgroundColor()}, not #12131a`);
  }

  // Electron 35 moved the details onto the event. Read either shape, so this
  // keeps working across an upgrade rather than silently catching nothing.
  win.webContents.on('console-message', (...received) => {
    const first = received[0];
    const detail = first && typeof first === 'object' && 'level' in first
      ? first
      : { level: received[1], message: received[2] };
    const level = String(detail.level);
    // A blocked resource is reported here and nowhere else, so a policy that
    // refuses its own stylesheet looks like a page that simply came up wrong.
    if (/Content Security Policy/i.test(String(detail.message))) {
      problems.push('the policy blocked something the page needs: ' + detail.message);
    } else if (level === 'error' || level === 'warning' || Number(level) >= 2) {
      problems.push('console: ' + detail.message);
    }
  });
  win.webContents.on('preload-error', (_e, file, err) => {
    problems.push(`preload ${file}: ${err.message}`);
  });
  win.webContents.on('did-fail-load', (_e, code, why) => {
    problems.push(`the page did not load: ${why} (${code})`);
  });

  await win.loadFile(path.join(RENDERER, 'index.html'));
  await new Promise((r) => setTimeout(r, 1200));

  const checks = await win.webContents.executeJavaScript(`(() => {
    const bridge = window[${JSON.stringify('justzip')}] || {};
    const site = document.getElementById('site');
    const licences = document.getElementById('licences');
    return {
      bridgeIsThere: typeof window[${JSON.stringify('justzip')}] === 'object' && window[${JSON.stringify('justzip')}] !== null,
      missing: ${JSON.stringify(BRIDGE)}.filter((k) => k !== 'turn' && typeof bridge[k] !== 'function'),
      turnBridge: bridge.turn && Object.keys(bridge.turn).sort().join(',') + ':' + Object.values(bridge.turn).every((f) => typeof f === 'function'),
      extra: Object.keys(bridge).filter((k) => !${JSON.stringify(BRIDGE)}.includes(k) && !${JSON.stringify(BRIDGE_VALUES)}.includes(k)),
      valuesOk: typeof bridge.version === 'string' && typeof bridge.folderButton === 'boolean',
      version: bridge.version,
      folderButton: bridge.folderButton,
      mediaUrl: typeof bridge.fileUrl === 'function' ? bridge.fileUrl('/tmp/a b.txt') : null,
      node: typeof window.require + '/' + typeof window.process,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      radius: getComputedStyle(document.documentElement).getPropertyValue('--radius').trim(),
      titlebar: (() => {
        const t = document.querySelector('.titlebar');
        const n = t && t.querySelector('.k-titlebar-name');
        return t ? { h: t.offsetHeight, name: n ? n.textContent : null, title: document.title } : { h: null, name: null, title: document.title };
      })(),
      inlineStyles: document.querySelectorAll('[style]').length,
      hasFooter: !!document.querySelector('footer'),
      siteText: site ? site.innerText.replace(/\\s+/g, ' ').trim() : null,
      licencesText: licences ? licences.innerText.replace(/\\s+/g, ' ').trim() : null,
      licencesFirst: (() => {
        // The licences lead the left place, which the language shares.
        const kids = [...document.querySelectorAll('footer > *')].map((n) => n.id || n.className);
        const left = document.querySelector('footer > .k-footer-start');
        return kids.join(',') === 'k-footer-start,k-footer-promise,site' && !!left && !!left.firstElementChild && left.firstElementChild.id === 'licences';
      })(),
      // The language button is there only when there is a choice to make: with
      // English alone it is absent.
      offered: window.Kit.offered().map(([code]) => code),
      languageButton: !!document.getElementById('language'),
      // plan, a separate script here, says its sentences in the window's words.
      planWords: window.justzipPlan.words().t === window.Kit.t && window.justzipPlan.words().tn === window.Kit.tn,
      promise: (document.querySelector('footer .k-footer-promise') || {}).textContent,
      inFooter: !!(site && site.closest('footer')) && !!(licences && licences.closest('footer')),
      title: document.title,
    };
  })()`);

  if (!checks.bridgeIsThere) problems.push('the preload did not expose window.justzip at all');
  // The start screen's skill line, as every tool has it, and Copy skill's text is Zip's own SKILL.md.
  const skillLine = await win.webContents.executeJavaScript(`(async () => {
    const line = document.querySelector('#start .k-skill');
    const text = await window.justzip.skillText();
    return { shown: !!line && !!line.offsetParent, words: line ? line.textContent : '', own: /^---[\\s\\S]*name: justzip/m.test(text) };
  })()`);
  if (!skillLine.shown || !/Copy skill/.test(skillLine.words)) problems.push('the start screen has no Copy skill line: ' + JSON.stringify(skillLine));
  if (!skillLine.own) problems.push('Copy skill does not give Just Zip\'s own SKILL.md');
  // Press the real button under the app's real permission handler: a handler that refuses
  // everything makes the clipboard write fail while the text above still reads fine. A hidden
  // window is never focused and the clipboard refuses an unfocused page, so the test has
  // Chromium treat the page as focused for the press.
  win.webContents.debugger.attach();
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  const copied = await win.webContents.executeJavaScript(`(async () => {
    const b = [...document.querySelectorAll('#start .k-skill button')].find((x) => /^Copy skill$/.test(x.textContent.trim()));
    if (!b) return 'no Copy skill button';
    b.click();
    for (let n = 0; n < 20 && b.textContent.trim() === 'Copy skill'; n++) await new Promise((r) => setTimeout(r, 100));
    return b.textContent.trim();
  })()`, true);
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
  win.webContents.debugger.detach();
  if (copied !== 'Copied') problems.push('pressing Copy skill did not copy: the button said ' + JSON.stringify(copied));
  if (checks.turnBridge !== 'answer,current,onTurn:true') problems.push('the bridge\'s turn is not answer, current and onTurn: ' + checks.turnBridge);
  if (checks.missing.length) problems.push('the bridge is missing: ' + checks.missing.join(', '));
  if (checks.extra.length) problems.push('the bridge exposes more than it promised: ' + checks.extra.join(', '));
  if (checks.node !== 'undefined/undefined') problems.push('node leaked into the page: ' + checks.node);
  if (!/^justzip-media:\/\//.test(String(checks.mediaUrl))) {
    problems.push('fileUrl does not return a media scheme URL: ' + checks.mediaUrl);
  }
  if (String(checks.mediaUrl).includes(' ')) problems.push('fileUrl left a space unencoded, so paths with spaces will not open');

  // A stylesheet that did not apply is the usual sign of a policy blocking
  // its own assets, so this reads a computed value rather than looking for
  // the tag, which would be there either way.
  if (checks.bodyBackground === 'rgba(0, 0, 0, 0)') {
    problems.push('the stylesheet did not apply, check the Content Security Policy');
  }
  if (!checks.accent) problems.push('--accent is not set, so the house palette is not loaded');
  if (!checks.radius) problems.push('--radius is not set, so the house palette is not loaded');
  // The title strip: under the traffic lights on a Mac; on Windows and Linux
  // the app's own dark title bar, the system buttons' height, with the
  // window's name in it (the kit's frame, decided 2026-11-20).
  if (checks.titlebar.h !== (process.platform === 'darwin' ? 28 : 32)) {
    problems.push(`the title strip on ${process.platform} is ${checks.titlebar.h}px high`);
  }
  if (process.platform === 'darwin' ? checks.titlebar.name !== null : (!checks.titlebar.title || checks.titlebar.name !== checks.titlebar.title)) {
    problems.push(`the title bar's name on ${process.platform}: ${JSON.stringify(checks.titlebar)}`);
  }
  if (checks.inlineStyles) {
    problems.push(`${checks.inlineStyles} style attributes in the page, which the policy blocks. Put them in the stylesheet`);
  }

  if (!checks.hasFooter) problems.push('there is no footer, and the footer is not optional');
  if (!checks.inFooter) problems.push('the two footer controls are not in the footer');
  if (!/^Powered by PonderDev$/.test(String(checks.siteText))) {
    problems.push('the PonderDev credit is wrong or missing: ' + checks.siteText);
  }
  if (!/^Licences and credits$/.test(String(checks.licencesText))) {
    problems.push('the licences control is wrong or missing: ' + checks.licencesText);
  }
  // The kit's footer (decided 2026-11-20): the licences on the left, the
  // promise in the middle and the credit on the right.
  if (!checks.licencesFirst) problems.push('the footer is the licences, then the promise, then the credit: the order is wrong');
  if (checks.promise !== 'Nothing is uploaded, and your originals are never touched.') problems.push('the footer promise is wrong: ' + checks.promise);
  if (checks.languageButton !== (checks.offered.length > 1)) problems.push(`the language button should show only when more than one language is offered: ${checks.offered.join(', ')} / ${checks.languageButton}`);
  if (checks.offered.length === 1 && checks.languageButton) problems.push('with English alone there is no language to choose, so no language button');
  if (!checks.planWords) problems.push('plan does not say its sentences in the window\'s words (plan.useWords(Kit) in app.js)');
  // The main side answers the language it is told (kit/lang.cjs through the bridge).
  const told = await win.webContents.executeJavaScript(`window.justzip.language('en')`);
  if (told !== 'en') problems.push('main did not take the window\'s language: ' + told);
  if (!checks.valuesOk) problems.push(`the bridge's version and folderButton should be a string and a boolean: ${checks.version} / ${checks.folderButton}`);
  if (checks.folderButton !== (process.platform !== 'darwin')) problems.push('folderButton should be true everywhere but a Mac: ' + checks.folderButton);

  await checkTheWindow(win);
  await checkDoneScreens(win);
  await checkBoxes(win);
  await checkTheCheck(win);
  await checkFit(win);
  await checkYourTurn(win);
  await checkLanguageSwitch(win);

  if (shot) fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG());

  console.log(problems.length
    ? 'PROBLEMS:\n  ' + problems.join('\n  ')
    : 'window ok: ' + JSON.stringify(checks));
  app.exit(problems.length ? 1 : 0);
});

setTimeout(() => { console.error('timed out'); app.exit(2); }, 120000);
