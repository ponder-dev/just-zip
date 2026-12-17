'use strict';

/*
 * The wiring, and nothing else.
 *
 * Lifecycle, window options, the licences window, reveal, open-site, the media
 * scheme, and then Just Zip's own handlers at the bottom. Everything this app
 * decides is in src/plan.js and everything it does is in src/engine.cjs,
 * neither of which knows Electron exists, so src/cli.cjs is a wrapper rather
 * than a second implementation and the two cannot drift apart.
 *
 * Just Zip: make an archive the other person can actually open, and open the
 * ones you are sent. It all happens on your own machine.
 *
 * Two rules hold throughout. The files you pick are only ever read, and the
 * app never touches the network: no updater, no telemetry, no version check.
 * What can leave this machine is the person's own browser being told to open
 * a page, and nothing else: ponderdev.com from one handler that takes no
 * arguments, a sibling tool's page on ponderdev.com by an id from a fixed list
 * (kit/family.cjs), and this tool's own issue page on GitHub for a wrong
 * translation (kit/lang.cjs). No data is sent by the app itself.
 */

const { app, BrowserWindow, screen, ipcMain, dialog, shell, protocol, session } = require('electron');
// The frame: a dark title bar of the app's own on Windows and Linux, the traffic lights on a Mac.
const { frame, dress } = require('./kit/window.cjs');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { Readable } = require('node:stream');

const plan = require('./plan.js');
const engine = require('./engine.cjs');

// The window's language on this side too, so a picker's title and every
// message sent to the window say the same language as the page. The window
// tells it the language as it starts; until then it is English. plan and the
// engine say things through the same words, so their notes, reasons and
// errors arrive translated (the command line never hands words over, and
// stays English).
const { language } = require('./kit/lang.cjs');
const { offerMenuEntry } = require('./kit/desktop.cjs');
const { family } = require('./kit/family.cjs');
// Your turn in a flow (CONTRACT.md section 13): the belt opens this window with files handed in.
const { create: createTurn } = require('./kit/turn.cjs');
const words = language({
  ipcMain, shell,
  strings: require('./renderer/strings.js'),
  issues: 'https://github.com/ponder-dev/just-zip/issues',
  tool: 'Just Zip',
});
plan.useWords(words);
// "Try Just Fits": a sibling's page on ponderdev.com, by id only.
family({ ipcMain, shell });

let win = null;

// The tool's own version, from its package.json, for the start screen. Not
// app.getVersion(): run by a test or a harness, Electron reports its own.
const APP_VERSION = (() => {
  try { return require(path.join(__dirname, '..', 'package.json')).version; } catch (e) { return app.getVersion(); }
})();

// Windows starts an Open window in Downloads, which is usually empty and
// filtered to nothing, so every Open window here starts in the folder of the
// last file chosen (from a dialog or a drop), else Documents.
let lastOpenDir = null;
// The flow the window was opened for, if any (set in registerHandlers, before the first window).
let beltTurn = null;
let licenceWindow = null;

/*
 * The one long job that can be running, so that cancelling it needs no handle
 * passed back and forth through the bridge. This app does one thing at a time
 * on purpose: two archives being written at once is not a feature anybody
 * asked for and is four more states to get wrong.
 */
let running = null;

/** Send to the page, if there is still a page. */
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/* --- serving the files to the page ------------------------------------- */

/*
 * The page is loaded from disk and has to show what the person using the app
 * picked, so something has to bridge the two. The tempting shortcut is
 * webSecurity: false, which lets any page read any file and is not a shortcut,
 * it is turning the wall off. Instead there is one scheme, and it serves
 * exactly the files that were chosen in the file dialog or dropped on the
 * window.
 *
 * The allowlist is the whole point. A protocol handler that will stream any
 * absolute path is a file read primitive dressed up as a convenience, so this
 * one resolves symlinks at both ends and refuses anything it was not handed.
 */
const MEDIA_SCHEME = 'justzip-media';
const allowed = new Set();

// Registered before the app is ready, which is the only time this can happen.
// standard so relative URLs and origins behave, secure so the page is not
// downgraded to mixed content, supportFetchAPI and stream so a <video> or an
// <audio> can ask for byte ranges and seek.
protocol.registerSchemesAsPrivileged([{
  scheme: MEDIA_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);

/*
 * Just Zip shows no media. It shows names and sizes, which are strings, so the
 * scheme is never asked for a file by the page.
 *
 * It is kept anyway, registered and refusing, rather than deleted. The window
 * test exercises it, and what that test actually proves is that a protocol
 * handler in this family will not stream an arbitrary absolute path. Removing
 * the scheme would remove the proof along with it, and the next tool built
 * from this shell would inherit a handler nobody had watched refuse anything.
 */
const MEDIA_TYPES = {
  '.txt': 'text/plain', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
};

/** Add picked files to the set the media scheme will serve. */
function allowMedia(paths) {
  for (const p of paths) {
    try {
      allowed.add(fs.realpathSync(path.resolve(p)));
    } catch (err) {
      // A file that cannot be resolved cannot be served either, so there is
      // nothing to record and nothing to report here.
    }
  }
  return paths;
}

/**
 * A reason a person can read: the engine's own plain sentence when it made one
 * (it gives its errors a code), and never a raw Node, zlib or errno message
 * with a path in it.
 */
function plainReason(err) {
  const code = err && err.code;
  const message = String((err && err.message) || '').replace(/[.\s]+$/, '');
  if (message && typeof code === 'string' && /^[a-z][a-z-]*$/.test(code)) return message;
  return words.t('it could not be read, and it may be damaged or not an archive at all');
}

/**
 * The entries of an archive for the listing, each marked with what Unpack will
 * do to it when it will not write it as it is: the same refusals the plan
 * makes, matched to the entry they came from.
 */
function markEntries(entries, refused) {
  const byName = new Map();
  for (const skip of refused) {
    if (skip.reason === 'junk') continue;
    if (!byName.has(skip.name)) byName.set(skip.name, []);
    byName.get(skip.name).push(skip);
  }
  const seen = new Map();
  return entries.map((entry) => {
    const resolved = plan.entryPath(entry.name);
    const key = resolved.ok ? resolved.path : String(entry.name);
    const count = (seen.get(key) || 0) + 1;
    seen.set(key, count);
    const list = byName.get(key) || [];
    // A duplicate is the second and later spellings of a name, not the first.
    const mark = list.find((skip) => (skip.reason === 'duplicate' ? count > 1 : true));
    return {
      name: entry.name, size: entry.size, isDir: entry.isDir,
      safe: resolved.ok,
      refusal: mark ? { reason: mark.reason, detail: mark.detail } : null,
    };
  });
}

/** Throws unless every path came out of the file dialog or a drop. */
function requireAllowed(paths) {
  for (const p of paths) {
    let real;
    try {
      real = fs.realpathSync(path.resolve(p));
    } catch (err) {
      throw new Error(words.t('Cannot read {name}', { name: path.basename(String(p)) }));
    }
    if (!allowed.has(real)) throw new Error(words.t('That file was not one you chose, so it will not be opened'));
  }
}

/** Nothing went in: say so, and say why when files were there but left out. */
function nothingToArchive(skipped) {
  const why = (skipped || []).filter((s) => s.reason !== 'junk').slice(0, 3).map((s) => `${s.name}: ${s.detail}`).join('; ');
  return why ? words.t('There is nothing to put in an archive. What was left out: {why}.', { why }) : words.t('There is nothing to put in an archive.');
}

function mediaUrl(file) {
  // Kept in the query rather than the path because a standard scheme
  // normalises its path, and a Windows path or one containing ".." must
  // survive the round trip byte for byte.
  return `${MEDIA_SCHEME}://file/?p=${encodeURIComponent(file)}`;
}

/**
 * Answers the media scheme, with byte ranges, so a long file can be scrubbed.
 * Called once the app is ready. Exported so the window test registers the
 * same handler the app uses rather than a stand-in written to pass.
 */
function serveMedia() {
  // Nothing in this app wants a camera, a microphone, a notification or a
  // location, so no request for one can be genuine.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, done) => done(perm === 'clipboard-sanitized-write'));   // only Copy skill's clipboard write; every other permission refused

  protocol.handle(MEDIA_SCHEME, async (request) => {
    const asked = new URL(request.url).searchParams.get('p');
    if (!asked) return new Response('No file asked for', { status: 400 });

    let file;
    try {
      file = fs.realpathSync(path.resolve(asked));
    } catch (err) {
      return new Response('Not found', { status: 404 });
    }
    if (!allowed.has(file)) return new Response('Not yours to read', { status: 403 });

    const stat = await fsp.stat(file);
    const type = MEDIA_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';

    // Chromium asks for ranges as soon as anyone drags a playhead, and a
    // handler that answers 200 with the whole file every time makes scrubbing
    // a long file feel broken.
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.get('range') || '').trim());
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else {
        start = Math.max(0, stat.size - Number(range[2]));
      }
      if (start > end || start >= stat.size) {
        return new Response('Range not satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` },
        });
      }
      status = 206;
    }

    const headers = {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      // Local files only, so there is nowhere for this to be cached to.
      'Cache-Control': 'no-store',
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;

    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status, headers });
  });
}

/* --- wiring ------------------------------------------------------------ */

// The window options live out here so the window test can build its window
// from the same object the app does. A test that writes its own options is
// testing its own options.
const WINDOW_OPTIONS = {
  width: 1100,
  height: 800,
  minWidth: 900,
  minHeight: 640,
  // The kit's frame: the title bar, and backgroundColor (the kit's --bg, so
  // nothing flashes while the page loads). The window test compares them.
  ...frame(),
  webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    // The version, for the start screen. A sandboxed preload cannot read
    // package.json, so it arrives on the window's argv and the preload hands
    // it over as bridge.version.
    additionalArguments: ['--app-version=' + APP_VERSION],
  },
};

// A laptop at 1366x768 has about 728 pixels of height left for a window once
// the taskbar (or the menu bar and Dock) is taken off, and a window opened
// taller than that put the bottom of the screen, the main button included,
// out of reach under the taskbar. So the window, and its minimum, are fitted
// to the work area of the screen it opens on.
function fitToScreen(opts) {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const fit = { ...opts };
  for (const [key, side] of [['width', 'width'], ['height', 'height'], ['minWidth', 'width'], ['minHeight', 'height']]) {
    if (typeof fit[key] === 'number') fit[key] = Math.min(fit[key], area[side]);
  }
  return fit;
}

/*
 * Exported so test/window.test.cjs can register the same handlers against its
 * own window. Without that the test would be checking a renderer that has
 * nothing to talk to, and would miss a handler going missing here.
 */
function registerHandlers({ argv = process.argv } = {}) {
  // Read before the first window is made. Files handed in go through the same
  // door a dropped file does, and once the person says Done or Skip the window
  // closes itself (a test keeps it open).
  beltTurn = createTurn({
    app, ipcMain, tool: 'justzip', argv,
    admit: (paths) => admitPaths(paths),
    getWindow: () => win,
    afterAnswer: () => { if (process.env.JUST_TEST_NO_WINDOW !== '1') setTimeout(() => app.quit(), 1500); },
  });

  // Nothing in this app navigates and nothing opens a second window of its
  // own, so both are refused rather than filtered. There is no allowlist to
  // get wrong if there is no allowlist.
  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (e) => e.preventDefault());
  });

  // Dropping a file is the same act of choosing as picking one, so it grants
  // the same permission. The paths can only have come from webUtils in the
  // preload, and allowMedia drops anything that does not resolve on disk.
  function admitPaths(paths) {
    const list = (Array.isArray(paths) ? paths : [paths]).filter((p) => typeof p === 'string');
    allowMedia(list);
    const admitted = list.filter((p) => {
      try { return allowed.has(fs.realpathSync(path.resolve(p))); } catch (err) { return false; }
    });
    if (admitted.length) lastOpenDir = path.dirname(admitted[0]);
    return admitted;
  }
  ipcMain.handle('admit-dropped', async (_e, paths) => admitPaths(paths));

  // Only a file or folder this app chose or made: it is the same wall as
  // every other path channel here, not an exception to it.
  ipcMain.handle('reveal', (_e, file) => {
    requireAllowed([String(file)]);
    shell.showItemInFolder(path.resolve(String(file)));
  });

  // Takes no argument on purpose. A handler that accepts a URL and passes it
  // to the operating system hands the page whatever the OS will open, which
  // is a great deal more than a web address. There is one destination and it
  // is written here.
  ipcMain.handle('open-site', () => shell.openExternal('https://ponderdev.com'));
  // The start screen's skill line: the page that says what a skill is, and the skill that ships
  // with the app, for Copy skill. Neither takes anything from the page.
  ipcMain.handle('open-how-it-works', () => shell.openExternal('https://ponderdev.com/tools/just-zip/how-it-works'));
  ipcMain.handle('skill-text', () => fs.promises.readFile(path.join(__dirname, '..', 'agents', 'skills', 'justzip', 'SKILL.md'), 'utf8'));

  // The GPL wants its notices readable by whoever has the app, not just by
  // whoever finds the repo, so they open in a local window of their own. Also
  // a local file, also no network.
  ipcMain.handle('open-licences', () => {
    if (licenceWindow && !licenceWindow.isDestroyed()) return licenceWindow.focus();
    licenceWindow = new BrowserWindow({
      width: 720,
      height: 680,
      title: words.t('Licences and credits'),
      ...frame(),
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    dress(licenceWindow);
    licenceWindow.setMenuBarVisibility(false);
    licenceWindow.loadFile(path.join(__dirname, 'renderer', 'licenses.html'));
  });

  /* --- Just Zip's own handlers ---------------------------------------- */

  /*
   * Every channel here takes paths that came from the file
   * dialog or from a drop and nothing else. requireAllowed() is the check, and
   * it resolves symlinks at both ends so a path that normalises back onto an
   * allowed one is still allowed and one that does not is not.
   *
   * Only the roots are checked, because only the roots were chosen. Everything
   * under a folder somebody picked is theirs by the act of picking the folder,
   * and engine.scan does not follow links out of it.
   */

  ipcMain.handle('pick-files', async () => {
    const chosen = await dialog.showOpenDialog(win, {
      title: words.t('What should go in the archive (several at once is fine)'),
      buttonLabel: words.t('Add'),
      defaultPath: lastOpenDir || app.getPath('documents'),
      // On Windows and Linux one Open window cannot pick files and folders at
      // once: asked for both, it shows a folder picker, and single files can't
      // be chosen at all. There it picks files (folders still come in by
      // dropping); on a Mac it can do both, so it still does.
      properties: process.platform === 'darwin'
        ? ['openFile', 'openDirectory', 'multiSelections']
        : ['openFile', 'multiSelections'],
    });
    if (chosen.canceled) return [];
    lastOpenDir = path.dirname(chosen.filePaths[0]);
    return allowMedia(chosen.filePaths);
  });

  // Folders alone, for Windows and Linux, where the Open window above cannot
  // offer them (asked for both it shows a folder picker). The start screen has
  // Choose a folder there; a Mac's picker takes either, so it has no button.
  ipcMain.handle('pick-folder', async () => {
    const chosen = await dialog.showOpenDialog(win, {
      title: words.t('Which folder should go in the archive (several at once is fine)'),
      buttonLabel: words.t('Add'),
      defaultPath: lastOpenDir || app.getPath('documents'),
      properties: ['openDirectory', 'multiSelections'],
    });
    if (chosen.canceled || !chosen.filePaths.length) return [];
    lastOpenDir = path.dirname(chosen.filePaths[0]);
    return allowMedia(chosen.filePaths);
  });

  ipcMain.handle('pick-archive', async () => {
    const chosen = await dialog.showOpenDialog(win, {
      title: words.t('Which archive to open'),
      buttonLabel: words.t('Open'),
      defaultPath: lastOpenDir || app.getPath('documents'),
      properties: ['openFile'],
      filters: [{ name: words.t('Archives'), extensions: ['zip', 'tar', 'gz', 'tgz'] }],
    });
    if (chosen.canceled) return [];
    lastOpenDir = path.dirname(chosen.filePaths[0]);
    return allowMedia(chosen.filePaths);
  });

  /*
   * What was dropped, and therefore which of the two things this app does.
   *
   * One archive means "open this". Anything else means "put this in an
   * archive". The guess is made here rather than in the renderer because it
   * needs the reader, and it is shown to the person rather than acted on, so a
   * wrong guess costs one click rather than an archive.
   */
  ipcMain.handle('look-at', async (_e, paths) => {
    const list = (Array.isArray(paths) ? paths : []).map(String);
    requireAllowed(list);
    if (!list.length) return { mode: 'nothing' };

    if (list.length === 1 && fs.statSync(list[0]).isFile()) {
      try {
        const archive = await engine.readArchive(list[0]);
        const found = engine.inspect(archive);
        const planned = plan.planExtraction(archive.entries, { platform: process.platform });
        return {
          mode: 'open',
          path: list[0],
          name: path.basename(list[0]),
          kind: archive.kind,
          archiveBytes: archive.archiveBytes,
          totalBytes: archive.entries.reduce((n, entry) => n + entry.size, 0),
          files: archive.entries.filter((entry) => !entry.isDir).length,
          folders: archive.entries.filter((entry) => entry.isDir).length,
          entries: markEntries(archive.entries, planned.skipped).slice(0, 500),
          truncated: Math.max(0, archive.entries.length - 500),
          notes: found.notes,
          refused: planned.skipped.length,
          destination: path.basename(plan.extractDirFor(list[0], { exists: fs.existsSync })),
        };
      } catch (err) {
        // Named like an archive but unreadable is a broken download, not
        // something to zip. Offering to zip it hides the one thing the person
        // needs to know, so the reason is shown instead.
        if (plan.archiveKind(list[0])) {
          return { mode: 'broken', name: path.basename(list[0]), message: words.t('{name} cannot be opened: {reason}.', { name: path.basename(list[0]), reason: plainReason(err) }) };
        }
        // Not an archive at all, so it is something to put in one instead,
        // which is the other half of what this app does.
      }
    }

    const scanned = await engine.scan(list);
    const planned = plan.planArchive(scanned.items);
    return {
      mode: 'make',
      paths: list,
      names: list.map((p) => path.basename(p)),
      files: planned.entries.filter((entry) => !entry.isDir).length,
      folders: planned.entries.filter((entry) => entry.isDir).length,
      totalBytes: planned.totalSize,
      skipped: [...scanned.skipped, ...planned.skipped],
      warnings: planned.warnings,
      destination: path.basename(plan.archiveNameFor(list, { exists: fs.existsSync }) || 'Archive.zip'),
      empty: planned.entries.length === 0,
    };
  });

  ipcMain.handle('make-archive', async (_e, request) => {
    const list = (Array.isArray(request && request.paths) ? request.paths : []).map(String);
    requireAllowed(list);
    if (!list.length) throw new Error(words.t('There is nothing to put in an archive.'));

    // Beside what went in, under a name that is free. Never a save dialog that
    // offers to replace something: an original is the one thing that cannot be
    // recreated, and an interface that offers to destroy one will eventually
    // be clicked through.
    // In a flow the archive goes in the flow's folder, under a free name, not beside the originals.
    const suggested = plan.archiveNameFor(list, { exists: fs.existsSync });
    const out = path.resolve((beltTurn && beltTurn.outputFor(path.basename(suggested || 'Archive.zip'))) || suggested);
    const scanned = await engine.scan(list, { keepJunk: request.keepJunk, exclude: [out] });
    const planned = plan.planArchive(scanned.items, {
      keepJunk: request.keepJunk, portable: request.portable, level: request.level,
    });
    if (!planned.entries.length) throw new Error(nothingToArchive([...scanned.skipped, ...planned.skipped]));

    running = engine.control();
    try {
      const result = await engine.writeZip(planned.entries, out, {
        level: request.level,
        ctl: running,
        onProgress: (progress) => send('progress', progress),
      });
      allowMedia([result.path]);
      return {
        path: result.path,
        name: path.basename(result.path),
        entries: result.entries,
        files: planned.entries.filter((entry) => !entry.isDir).length,
        folders: planned.entries.filter((entry) => entry.isDir).length,
        bytes: result.bytes,
        originalBytes: result.originalBytes,
        zip64: result.zip64,
        saving: plan.savingSummary(result.originalBytes, result.bytes),
        skipped: [...scanned.skipped, ...planned.skipped],
        warnings: planned.warnings,
      };
    } catch (err) {
      // Stopped by the person: not an error, and the window puts the settings
      // back. (A stream destroyed by Cancel throws a plain Error, so the
      // handle is asked, not the error.)
      if (running && running.cancelled) return { cancelled: true };
      throw err;
    } finally {
      running = null;
    }
  });

  ipcMain.handle('extract-archive', async (_e, request) => {
    const file = String((request && request.path) || '');
    requireAllowed([file]);

    // In a flow the folder comes out in the flow's folder, under a free name, not beside the archive.
    const suggested = plan.extractDirFor(file, { exists: fs.existsSync });
    const into = (beltTurn && beltTurn.outputFor(path.basename(suggested))) || suggested;
    running = engine.control();
    try {
      const result = await engine.extract(file, into, {
        keepJunk: request.keepJunk,
        ctl: running,
        onProgress: (progress) => send('progress', progress),
      });
      allowMedia([result.path]);
      return {
        path: result.path,
        name: path.basename(result.path),
        // Nothing may have come out (every entry refused): then there may be no folder to show.
        folderMade: result.created !== false && fs.existsSync(result.path),
        files: result.files,
        directories: result.directories,
        bytes: result.bytes,
        skipped: result.skipped,
        warnings: result.warnings,
      };
    } catch (err) {
      if (running && running.cancelled) return { cancelled: true };
      throw err;
    } finally {
      running = null;
    }
  });

  // Takes no argument. There is one thing running at a time and this stops it,
  // which means there is nothing for the page to name and nothing to get wrong.
  ipcMain.handle('cancel', () => {
    if (running) running.cancel();
    return true;
  });
}

function createWindow() {
  win = new BrowserWindow({
    ...fitToScreen(WINDOW_OPTIONS),
  });
  dress(win);
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // A Linux AppImage asks once to be in the applications menu. After
  // the page has told main its language, so the question is in it.
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => { offerMenuEntry({ app, dialog, win, words }).catch(() => {}); }, 1500);
  });
}

// A test sets JUST_TEST_NO_WINDOW so requiring this file registers the
// handlers without also opening a window. require.main is not this file when
// Electron 43 runs from source (npm start), so it cannot be the guard.
if (process.env.JUST_TEST_NO_WINDOW !== '1') {
  registerHandlers();
  app.whenReady().then(() => {
    serveMedia();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

module.exports = {
  registerHandlers, serveMedia, allowMedia, requireAllowed, mediaUrl,
  WINDOW_OPTIONS, MEDIA_SCHEME,
  turn: () => beltTurn,
};
