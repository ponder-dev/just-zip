'use strict';

/*
 * The interface, and nothing that decides anything.
 *
 * Every judgement this app makes lives in src/plan.js, which is loaded here as
 * a plain script as well as being required by the engine and the command line.
 * That is the point of keeping it free of requires: the sentence the window
 * shows about a filename and the decision the engine takes about it are the
 * same function, not two implementations that have to be kept in step.
 *
 * The start screen, the file row, the drag veil, the run part and the footer
 * come from the kit (kit/kit.js); this file fills them with Just Zip's own
 * words and adds its two panels: putting things in an archive (make) and
 * taking things out of one (open).
 *
 * Every word it shows goes through the kit's language (Kit.t and Kit.tn, the
 * English sentence as the key), and what it hands the kit's parts is already
 * translated: the kit does not translate what it is given. plan.js says its
 * reasons and notes through the same words once it is handed them, below.
 *
 * The bridge is window.justzip, exposed by src/preload.cjs. There is no node
 * here, no require, no fetch. If window.justzip is missing, the preload failed:
 * run the window test, which reports it as a preload error rather than leaving
 * a page that looks like it just stopped.
 */

const api = window.justzip;
const plan = window.justzipPlan;

const el = (id) => document.getElementById(id);

// The language first, before anything shows a word: main is told it (so its
// pickers and messages follow), and plan, a separate script here, says its
// sentences in it too.
// reload: a page cannot reload itself here (every navigation is refused), so
// main reloads the window. keep: told just before it does, so what is on
// screen (above all a finished result) is put back in the new language.
Kit.languages({ tell: api.language, mistake: api.translationMistake, busy: () => busy, reload: api.reloadWindow, keep: () => keepForSwitch() });
plan.useWords(Kit);
const { t, tn } = Kit;

// "1 files" is the sort of line that tells a person the tool was written in a
// hurry, so every count is said through tn, which picks the right form for the
// number in the window's language.

/* --- state -------------------------------------------------------------- */

// Three things, and the first comes from main. Nothing here is derived and
// then kept, because a second copy of the truth is a second thing to be wrong.
let looked = null;      // what main said about what was dropped
let finished = null;    // what main said about what it just wrote
let busy = false;       // a make or an unpack is running
let stopped = false;    // Cancel was pressed, so the error that follows is ours
let lastRun = '';       // 'check' when that is what Try again repeats, and what Stop stopped
let lookToken = 0;      // which choosing is the latest, so a slow answer to an older one is ignored
let sayToken = 0;       // the same for the latest ticking of a box
const carried = Kit.store('justzip', { carry: {} });   // across a language switch, once

/* --- the parts ---------------------------------------------------------- */

const lookAtPicked = async (picking) => lookAt(await picking());

// Option A: nothing but the drop zone until something is in.
const start = Kit.start(el('start'), {
  name: 'Just Zip',
  version: api.version,
  line: t('Make an archive the other person can actually open, and open the ones you are sent.'),
  icon: 'archive',
  say: t('Drop files, a folder or an archive here'),
  choose: t('Choose files'),
  takes: t('Several files at once, or a whole folder. Zip archives are written; zip, tar.gz and tar are read.'),
  onChoose: () => { if (!busy) lookAtPicked(api.pickFiles); },
  // Open an archive: the picker filtered to the archives it can read.
  also: { label: t('Open an archive'), onClick: () => { if (!busy) lookAtPicked(api.pickArchive); } },
  // Copy skill puts the app's own SKILL.md on the clipboard; What's this?
  // says what a skill is, with How it works opening the page through main.
  skill: {
    copy: () => api.skillText(),
    about: () => api.openHowItWorks(),
  },
  // No onDrop here: the veil takes a drop anywhere in the window, the drop
  // zone included, so a drop on the zone is not taken twice.
});
start.buttons.choose.id = 'choose-files';
start.buttons.change.id = 'change';
start.buttons.also.id = 'choose-archive';

// Windows and Linux pickers take files or folders, never both in one, so
// there a folder has a button of its own beside the others. A Mac's picker
// takes either.
if (api.folderButton) {
  const folder = document.createElement('button');
  folder.type = 'button';
  folder.id = 'choose-folder';
  folder.className = 'btn btn-ghost';
  folder.textContent = t('Choose a folder');
  folder.addEventListener('click', () => { if (!busy) lookAtPicked(api.pickFolder); });
  start.buttons.also.before(folder);
}

const familyHint = Kit.hint(el('family-hint'), { open: (id) => api.openSibling(id) });

// Opened by a flow for one step: files handed in take the dropped-file path, a bar says where
// this is, and Done and Skip answer (the kit's turn part). Outside a flow it does nothing.
const belt = Kit.turn({ bridge: api.turn, onFiles: (paths) => lookAt(paths) });
const run = Kit.run(el('run'), {
  onCancel: () => cancel(),
  onReveal: () => { if (finished) api.revealFile(finished.path); },
  onAgain: () => again(),
  onRetry: () => (looked && looked.mode === 'open' ? (lastRun === 'check' ? check() : unpack()) : make()),
  onState: () => notes(),
});
run.buttons.cancel.id = 'cancel';
run.buttons.reveal.id = 'reveal';
run.buttons.again.id = 'again';
run.buttons.retry.id = 'retry';

const veil = Kit.veil({
  say: t('Drop files, a folder or an archive'),
  icon: 'archive',
  when: () => !busy,
  onDrop: async (files) => {
    try {
      await lookAt(await api.admitDropped([...files]));
    } catch (err) {
      start.error(plainError(err) || t('Something went wrong.'));
    }
  },
});
// Without a handler of its own, a drop outside the page's own targets would
// have the window navigate to the file. Main refuses the navigation as well,
// so this is the polite half of a belt and braces.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

Kit.footer(document.querySelector('footer'), {
  onSite: () => api.openSite(),
  onLicences: () => api.openLicences(),
});

// The settings in tabs, one row for each panel, so none of them sits under a
// fold (a setting nobody scrolls to might as well not exist). While both
// panels fit in the window the row hides and they show one under the other; a
// small window brings the tabs back.
const runState = () => el('run').dataset.state;

const makeTabs = Kit.tabs(el('make-tabs'), [['level', t('Compression')], ['what', t('What goes in')]], {
  panels: { level: el('make-panel-level'), what: el('make-panel-what') },
});
const openTabs = Kit.tabs(el('open-tabs'), [['inside', t('Inside')], ['unpacking', t('Unpacking')]], {
  panels: { inside: el('open-panel-inside'), unpacking: el('open-panel-unpacking') },
});


// The line above the main button is for before a run; once the button is
// pressed the run part says what is happening instead.
function notes() {
  const idle = runState() === 'idle';
  el('make-note').textContent = idle && looked && looked.mode === 'make'
    ? t('It will be written beside them as {name}.', { name: looked.destination }) : '';
  if (runState() !== 'done') el('done-notes').replaceChildren();
}

// ipcRenderer.invoke wraps a handler's error as "Error invoking remote
// method 'x': Error: <message>"; only the message is ours to show.
function plainError(err) {
  const text = String((err && err.message) || err || '');
  return text.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
}

// At a short window the run part sits below the fold, and a button that goes
// grey looks the same as nothing happening, so whatever the person is now
// waiting on, or has just got, is brought into view.
function inView() {
  el('run').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/** Start again: back to the drop zone, with the settings as they were. */
function again() {
  if (busy) return;
  lookToken++;
  el('stopped-note').textContent = '';
  familyHint.clear();
  looked = null;
  finished = null;
  stopped = false;
  el('make-panel').hidden = true;
  el('open-panel').hidden = true;
  unlock();
  start.error('');
  run.reset();
  start.reset();
}

// After a result the two main buttons are off: a second click would make a
// second archive, or unpack a second copy, beside the first. Start again, or
// choosing something else, brings them back. The settings stay in view.
function lock() {
  el('make-go').disabled = true;
  el('open-go').disabled = true;
  el('check-go').disabled = true;
}
function unlock() {
  el('make-go').disabled = false;
  el('open-go').disabled = false;
  el('check-go').disabled = false;
}

/* --- choosing ----------------------------------------------------------- */

/*
 * Everything arrives here: the pickers and a drop. One route, so the guess
 * about what somebody meant is made in one place and the ways of choosing
 * cannot behave differently.
 */
async function lookAt(paths) {
  if (busy || !paths || !paths.length) return;
  const mine = ++lookToken;
  const asked = choices();
  try {
    const seen = await api.lookAt(paths, asked);
    // Another drop or pick came in while this one was being read (a big folder
    // takes a while): the newest one wins, whatever order the answers come in.
    if (mine !== lookToken) return;
    if (seen.mode === 'open') showOpen(seen);
    else if (seen.mode === 'make') showMake(seen);
    else if (seen.mode === 'broken') {
      // Back to the start, so the previous file's name is not left beside an
      // error about another; the reason goes under the drop zone.
      again();
      start.error(seen.message);
    }
    // A box ticked while this was being read.
    if (JSON.stringify(choices()) !== JSON.stringify(asked)) await sayAgain();
  } catch (err) {
    if (mine !== lookToken) return;
    again();
    start.error(plainError(err) || t('Something went wrong.'));
  }
}

// What the boxes ask for: it changes what is left out, and so what is said before a run.
function choices() {
  return { keepJunk: el('keep-junk').checked, portable: el('portable').checked, keepJunkOut: el('keep-junk-out').checked };
}

/** A box was ticked: ask the plan again. An answer for an older choice is dropped. */
async function sayAgain() {
  const of = looked;
  if (!of) return;
  const mine = ++sayToken;
  let seen;
  try {
    seen = await api.lookAt(of.paths || [of.path], { ...choices(), again: true });
  } catch (err) {
    return;   // what is on the screen stays, and the run itself will say what is wrong
  }
  if (mine !== sayToken || looked !== of || seen.mode !== of.mode) return;
  looked = seen;
  if (seen.mode === 'make') sayMake(seen); else sayOpen(seen);
}
for (const id of ['keep-junk', 'portable', 'keep-junk-out']) el(id).addEventListener('change', sayAgain);

/** A list of short lines with an icon, built rather than concatenated. */
function fillNotes(list, lines, icon = 'info', tone = '') {
  list.replaceChildren();
  for (const line of lines) {
    const item = document.createElement('li');
    if (tone) item.className = tone;
    item.append(Kit.icon(icon), line);
    list.append(item);
  }
  return lines.length;
}

/* --- making ------------------------------------------------------------- */

// The settings' names, said here rather than read from plan.LEVELS, so the
// list of sentences can see them (plan's labels are the same English).
const LEVEL_WORDS = {
  store: t('No compression, fastest'),
  fast: t('Light, quick'),
  normal: t('Normal'),
  small: t('Smallest, slowest'),
};
const levels = el('level');
for (const [name, level] of Object.entries(plan.LEVELS)) {
  const option = document.createElement('option');
  option.value = name;
  option.textContent = LEVEL_WORDS[name] || level.label;
  if (name === plan.DEFAULT_LEVEL) option.selected = true;
  levels.append(option);
}

function showMake(seen) {
  looked = seen;
  finished = null;
  el('stopped-note').textContent = '';
  run.reset();
  unlock();
  el('open-panel').hidden = true;

  // One video or picture too big to send: zipping barely shrinks it, and Just
  // Fits does exactly that. 25 MB is the smallest common limit.
  const one = seen.names.length === 1 && !seen.folders ? Kit.kindOf(seen.names[0]) : '';
  if (['video', 'picture', 'heic'].includes(one) && seen.totalBytes > 25 * 1024 * 1024) {
    familyHint.show('justfits', t('Zipping will not make this much smaller. Just Fits shrinks a video or picture to fit a size limit.'));
  } else familyHint.clear();

  sayMake(seen);
  el('make-panel').hidden = false;
  // When nothing can go in, the reason is the only thing to read: on a short
  // window, where the settings are tabs, it is the tab that shows (set, not
  // reveal: the split may come a moment later, on the refit).
  if (seen.empty) makeTabs.set('what');
  notes();
}

/** What a make will take and leave out, as the boxes stand. */
function sayMake(seen) {
  start.landed({
    name: seen.names.length === 1 ? seen.names[0] : tn(seen.names.length, '{n} thing', '{n} things'),
    icon: seen.names.length === 1 && seen.folders ? 'folder' : 'file',
    facts: tn(seen.files, '{n} file, {size}', '{n} files, {size}', { size: plan.humanSize(seen.totalBytes) }),
  });

  // Everything the tool has already decided about somebody's files, said
  // before it does it rather than reported afterwards.
  const lines = [];
  const junk = seen.skipped.filter((s) => s.reason === 'junk');
  if (junk.length) {
    const names = junk.slice(0, 3).map((s) => s.name).join(', ');
    lines.push(junk.length > 3
      ? tn(junk.length, '{n} file left out as junk: {names} and more.', '{n} files left out as junk: {names} and more.', { names })
      : tn(junk.length, '{n} file left out as junk: {names}.', '{n} files left out as junk: {names}.', { names }));
  }
  const links = seen.skipped.filter((s) => s.reason === 'link');
  if (links.length) lines.push(tn(links.length, '{n} link is left out, and what it points at is not pulled in.', '{n} links are left out, and what they point at is not pulled in.'));
  // Everything else it will leave out, said now and not after: a file it
  // cannot read, a name that is already taken, a name it refuses.
  lines.push(...describeLeftOut(seen.skipped.filter((s) => s.reason !== 'junk' && s.reason !== 'link'), 'will'));
  for (const warning of seen.warnings.slice(0, 4)) lines.push(t('{name}: {detail}.', { name: warning.name, detail: warning.detail }));
  if (seen.warnings.length > 4) lines.push(tn(seen.warnings.length - 4, 'And {n} more name like that.', 'And {n} more names like that.'));
  if (seen.empty) lines.push(t('Nothing here can be put in an archive.'));
  el('make-notes').textContent = lines.join(' ');

  // After a result, or during a run, the button stays off whatever a box says.
  el('make-go').disabled = busy || !!(finished && !finished.cancelled) || !!seen.empty;
}

async function make() {
  if (!looked || looked.mode !== 'make' || busy) return;
  lastRun = 'make';
  begin(t('Making the archive'));
  try {
    finished = await api.makeArchive({
      paths: looked.paths,
      level: levels.value,
      keepJunk: el('keep-junk').checked,
      portable: el('portable').checked,
    });
    end();
    if (finished.cancelled) return stop();
    belt.made(finished.path);   // in a flow, the archive in the flow's folder wakes Done up
    renderDone('make', finished);
  } catch (err) {
    end();
    stopped ? stop() : run.failed(plainError(err) || t('Something went wrong.'));
    inView();
  }
}
el('make-go').addEventListener('click', make);

/* --- opening ------------------------------------------------------------ */

function showOpen(seen) {
  looked = seen;
  finished = null;
  el('stopped-note').textContent = '';
  run.reset();
  unlock();
  el('make-panel').hidden = true;

  sayOpen(seen);
  el('open-panel').hidden = false;
  notes();
}

/** What is inside and what Unpack will leave out, as the box stands. */
function sayOpen(seen) {
  start.landed({
    name: seen.name,
    icon: 'archive',
    facts: tn(seen.files, '{n} file, {size} once unpacked, from {archive}', '{n} files, {size} once unpacked, from {archive}', {
      size: plan.humanSize(seen.totalBytes), archive: plan.humanSize(seen.archiveBytes),
    }),
  });

  const listing = el('open-listing');
  listing.replaceChildren();
  for (const entry of seen.entries) {
    const item = document.createElement('li');
    item.className = 'k-row';
    const name = document.createElement('span');
    name.className = 'k-row-name';
    name.textContent = entry.isDir ? `${entry.name.replace(/\/$/, '')}/` : entry.name;
    const note = document.createElement('span');
    note.className = 'k-row-note';
    note.textContent = entry.isDir ? '' : plan.humanSize(entry.size);
    item.append(Kit.icon(entry.isDir ? 'folder' : 'file'), name, note);
    // The one thing worth coloring in a list of names: an entry that will not
    // be written, with its reason on a line of its own (it can be long, and a
    // reason cut off by the edge of the window is no reason).
    if (entry.refusal) {
      item.classList.add('refused');
      note.textContent = refusalMark(entry.refusal.reason);
      const why = document.createElement('span');
      why.className = 'why';
      why.textContent = entry.refusal.detail;
      item.append(why);
    }
    listing.append(item);
  }
  if (seen.truncated) {
    const item = document.createElement('li');
    item.className = 'k-row';
    const more = document.createElement('span');
    more.className = 'k-row-name';
    more.textContent = tn(seen.truncated, 'And {n} more file not listed here. Unpacking takes it too.', 'And {n} more files not listed here. Unpacking takes them all.');
    item.append(more);
    listing.append(item);
  }

  const refused = describeLeftOut(seen.refused, 'will');
  // The refusals are named above; the engine's own counts of the same kinds would say them twice.
  const named = new Set(['unsafe', 'link', 'encrypted', 'method']);
  fillNotes(el('open-notes'), [...refused, ...seen.notes.filter((note) => !named.has(note.kind)).map((note) => note.message)]);
  sayDestination(seen.destination);
}

function sayDestination(name) {
  el('open-destination').textContent = t('It will be unpacked beside the archive, into a new folder called {name}. Nothing that is already there is touched.', { name });
}

async function unpack() {
  if (!looked || looked.mode !== 'open' || busy) return;
  lastRun = 'unpack';
  // A tar has no index, so it is read once more before the bar can move, and
  // on a big one that looks like a stall. Said in the line the entry names
  // take over as soon as the first file comes out.
  begin(t('Unpacking the archive'), looked.kind === 'zip' ? '' : t('A tar has no index, so it is read through once before the first file comes out.'));
  try {
    finished = await api.extractArchive({
      path: looked.path,
      keepJunk: el('keep-junk-out').checked,
    });
    end();
    if (finished.cancelled) return stop();
    if (finished.folderMade) belt.made(finished.path);   // in a flow, the folder in the flow's folder wakes Done up
    renderDone('open', finished);
  } catch (err) {
    end();
    stopped ? stop() : run.failed(plainError(err) || t('Something went wrong.'));
    inView();
  }
}
el('open-go').addEventListener('click', unpack);

/* --- checking ------------------------------------------------------------ */

// The command line's `check`. It makes nothing, so there is no folder to show, Unpack it stays
// ready, and a flow is told nothing.
async function check() {
  if (!looked || looked.mode !== 'open' || busy) return;
  lastRun = 'check';
  begin(t('Checking the archive'), looked.kind === 'zip' ? '' : t('A tar has no index, so it is read through once before it is checked.'));
  try {
    finished = await api.checkArchive({ path: looked.path });
    end();
    if (finished.cancelled) return stop();
    renderCheck(finished);
  } catch (err) {
    end();
    stopped ? stop() : run.failed(plainError(err) || t('Something went wrong.'));
    inView();
  }
}
el('check-go').addEventListener('click', check);

/** The verdict, told apart as `check` tells it: nothing unread or damaged ever looks like success. */
function renderCheck(result) {
  const { checked, problems, unchecked, name } = result;
  const zip = result.kind === 'zip';
  const cut = result.endMarker === false;
  const read = zip
    ? tn(checked, '{n} entry matched its checksum.', '{n} entries, every one matching its checksum.')
    : tn(checked, '{n} entry was read to the end, though a tar stores no checksum to compare.', '{n} entries, every one read to the end, though a tar stores no checksum to compare.');
  let title; let detail;
  if (problems.length) {
    title = t('Damaged: {name}', { name });
    detail = tn(problems.length, '{n} of {total} entries is not what the archive says it is.', '{n} of {total} entries are not what the archive says they are.', { total: checked + problems.length });
  } else if (unchecked.length) {
    title = t('Not all of it could be checked: {name}', { name });
    detail = `${checked ? read : t('Nothing was read.')} ${t('This does not say the archive is intact.')}`;
  } else if (!checked) {
    title = t('Nothing in it to read: {name}', { name });
    detail = '';
  } else {
    title = zip ? t('Whole: {name}', { name }) : t('Read to the end: {name}', { name });
    detail = read;
  }
  const named = [...problems, ...unchecked];
  const lines = named.slice(0, 8).map((item) => t('{name}: {detail}.', { name: item.name, detail: item.detail }));
  if (named.length > 8) lines.push(tn(named.length - 8, 'And {n} more name like that.', 'And {n} more names like that.'));
  if (cut) lines.unshift(t('This tar has no end marker, so if files are missing from its end, there is no way to tell.'));
  const over = named.length > 0 || cut;
  showDone(title, detail, '', '', lines, { reveal: false, over });
  if (over) for (const li of el('done-notes').children) li.classList.add('warn');
}

/* --- working ------------------------------------------------------------ */

let stopWatching = null;

// A whole percent, written the way the window's language writes one ("50 %"
// in French, "50%" in English).
const percent = (fraction) => Kit.num(Math.round(fraction * 100) / 100, { style: 'percent' });

function begin(what, note = '') {
  busy = true;
  stopped = false;
  finished = null;
  el('stopped-note').textContent = '';
  el('make-go').disabled = true;
  el('open-go').disabled = true;
  el('check-go').disabled = true;
  veil.say(t('Wait for this one to finish'));
  // A tar's read-through has no length to show yet: the bar sweeps (the kit's
  // rule for a step that can't be measured) until the first entry comes out.
  run.working(note ? { what, unknown: true, note } : { what, count: percent(0), fraction: 0, file: note });
  inView();

  if (stopWatching) stopWatching();
  stopWatching = api.onProgress((progress) => {
    const fraction = progress.fraction || 0;
    if (note && !progress.entry) return;   // still reading the tar through: keep sweeping
    run.working({ what, count: percent(fraction), fraction, file: progress.entry || '' });
  });
}

function end() {
  busy = false;
  el('make-go').disabled = !!(looked && looked.empty);
  el('open-go').disabled = false;
  el('check-go').disabled = false;
  veil.say(t('Drop files, a folder or an archive'));
  if (stopWatching) { stopWatching(); stopWatching = null; }
}

async function cancel() {
  stopped = true;
  await api.cancel();
}

// Stopped: the settings are as they were, ready to go again, and the person
// is told it stopped, and what was kept: the files already unpacked, or nothing
// (the engine removes an unfinished archive or file).
function stop() {
  stopped = false;
  run.reset();
  if (finished && finished.destination) sayDestination(finished.destination);   // the first name may be taken now
  // A check writes nothing, so there is nothing to say about what was left.
  el('stopped-note').textContent = lastRun === 'check' ? t('Stopped.') : finished && finished.saved
    ? tn(finished.saved, 'Stopped. {n} file was saved in {name}.', 'Stopped. {n} files were saved in {name}.', { name: finished.name })
    : t('Stopped. Nothing half made was left behind.');
}

/* --- done --------------------------------------------------------------- */

/**
 * Entries left out, in sentences. Grouped by the reason and the sentence, not
 * by the reason alone: six entries refused as unsafe can be refused for six
 * different reasons, and printing the first one's sentence over all of them
 * says something untrue about five of them. tense: 'will' before it is done,
 * 'did' after.
 */
function describeLeftOut(skipped, tense = 'did') {
  const lines = [];
  const groups = new Map();
  for (const item of skipped || []) {
    const key = `${item.reason}\u0000${item.detail}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const [, items] of groups) {
    const names = items.slice(0, 3).map((i) => i.name).join(', ');
    const detail = items[0].detail;
    const more = items.length > 3;
    if (tense === 'will') {
      lines.push(more
        ? tn(items.length, '{n} will be left out: {detail}. {names} and more.', '{n} will be left out: {detail}. {names} and more.', { detail, names })
        : tn(items.length, '{n} will be left out: {detail}. {names}.', '{n} will be left out: {detail}. {names}.', { detail, names }));
    } else {
      lines.push(more
        ? tn(items.length, '{n} left out: {detail}. {names} and more.', '{n} left out: {detail}. {names} and more.', { detail, names })
        : tn(items.length, '{n} left out: {detail}. {names}.', '{n} left out: {detail}. {names}.', { detail, names }));
    }
  }
  return lines;
}

/** The short mark beside an entry Unpack will not write; the reason is on the line under it. */
function refusalMark(reason) {
  return {
    encrypted: t('password protected'),
    link: t('a link'),
    special: t('a special entry'),
    duplicate: t('same name as another entry'),
    unsafe: t('refused'),
    method: t('cannot be read'),
  }[reason] || t('left out');
}

/** Every decision taken about somebody's files, in sentences, after the fact. */
function describe(skipped, warnings) {
  const lines = describeLeftOut(skipped, 'did');
  for (const warning of (warnings || []).slice(0, 4)) lines.push(t('{name}: {detail}.', { name: warning.name, detail: warning.detail }));
  if ((warnings || []).length > 4) lines.push(tn(warnings.length - 4, 'And {n} more name like that.', 'And {n} more names like that.'));
  return lines;
}

/**
 * What did not go the way it was asked: everything left out except what is
 * said before and chosen (junk, and a link in an archive being made). Those
 * are what make a result partial, in the title and not only in a note.
 */
function leftOutCount(mode, skipped) {
  return (skipped || []).filter((s) => s.reason !== 'junk' && !(mode === 'make' && s.reason === 'link')).length;
}

/** The finished card for a make or an unpack, honest about how far it got. */
function renderDone(mode, result) {
  const left = leftOutCount(mode, result.skipped);
  const lines = [];
  let title; let detail; let where = ''; let reveal = true; let revealLabel;
  if (mode === 'make') {
    detail = result.originalBytes
      ? tn(result.files, '{n} file went in, and the archive is {size}', '{n} files went in, and the archive is {size}', { size: result.saving })
      : tn(result.files, '{n} file went in. Everything in it is empty, so there is nothing to compare.', '{n} files went in. Everything in it is empty, so there is nothing to compare.');
    title = left
      ? tn(left, 'Archive made, but {n} thing was left out: {name}', 'Archive made, but {n} things were left out: {name}', { name: result.name })
      : t('Archive made: {name}', { name: result.name });
    where = t('Written to {path}', { path: result.path });
    revealLabel = t('Show me the file');
    if (result.zip64) lines.push(t('Written with zip64, because it is past one of the old 4GB or 65535 entry limits.'));
  } else {
    revealLabel = t('Show me the folder');
    if (!result.files && !result.directories) {
      // Nothing came out. The headline says so, and no folder is offered:
      // there is none worth opening.
      title = t('Nothing was unpacked: {name}', { name: result.name });
      detail = left ? t('Every entry in it was left out, and the reasons are below.') : t('There was nothing in it to unpack.');
      reveal = false;
      if (result.folderMade) lines.push(t('An empty folder was made: {path}', { path: result.path }));
    } else {
      // Two counts in one sentence: the folders' count is said whole (with its
      // own plural) and goes into the files' sentence as a slot.
      detail = tn(result.files, '{n} file and {folders}, {size}.', '{n} files and {folders}, {size}.', {
        folders: tn(result.directories, '{n} folder', '{n} folders'), size: plan.humanSize(result.bytes),
      });
      title = left
        ? tn(left, 'Unpacked, but {n} thing was left out: {name}', 'Unpacked, but {n} things were left out: {name}', { name: result.name })
        : t('Unpacked: {name}', { name: result.name });
      where = t('Unpacked into {path}', { path: result.path });
    }
  }
  // A tar with no end marker is a warning after the run too, as it is exit 3 on the command line.
  const cut = result.endMarker === false;
  if (cut) lines.unshift(t('This tar has no end marker, so if files are missing from its end, there is no way to tell.'));
  lines.push(...describe(result.skipped, result.warnings));
  if (result.unmarked) lines.push(t('The archive is marked as downloaded, and that mark could not be put on what was unpacked, so nothing in it will be asked about before it runs.'));
  lock();
  showDone(title, detail, where, revealLabel, lines, { reveal, over: left > 0 || cut || (mode === 'open' && !result.files && !result.directories) });
  // What the notes say about what was left out is a warning, not a footnote.
  if (left) for (const li of el('done-notes').children) li.classList.add('warn');
  else if (cut) el('done-notes').firstElementChild.classList.add('warn');
}

function showDone(title, detail, where, revealLabel, lines, { reveal = true, over = false } = {}) {
  // The full path, because nothing asked where to put it: without this the
  // only way to learn where it went is to click the reveal button.
  run.done({ title, detail, where, reveal, revealLabel, tone: over ? 'over' : '' });
  fillNotes(el('done-notes'), lines.filter(Boolean));
  inView();
}

/* --- across a language switch -------------------------------------------- */

/*
 * Picking another language reloads the window, which would drop what is on
 * screen. Told just before, this keeps what was chosen and, above all, the
 * result of a finished run (where the archive went and what was left out),
 * once, for the page that loads next to put back in the new language.
 */
function keepForSwitch() {
  if (!looked) return;
  const options = {};
  for (const id of OPTION_BOXES) options[id] = el(id).checked;
  carried.set('carry', { paths: looked.paths || [looked.path], options, level: el('level').value, tabs: { make: makeTabs.value(), open: openTabs.value() }, result: finished && !finished.cancelled ? { mode: looked.mode === 'open' ? (finished.problems ? 'check' : 'open') : 'make', finished } : null });
}

// The choices on the make and unpack screens, which a language switch must not undo.
const OPTION_BOXES = ['keep-junk', 'portable', 'keep-junk-out'];

async function restore() {
  const carry = carried.get('carry');
  carried.set('carry', {});
  if (!carry || !Array.isArray(carry.paths) || !carry.paths.length) return;
  try {
    // The boxes first, so the files are looked at as they stand.
    if (carry.options && typeof carry.options === 'object') {
      for (const id of OPTION_BOXES) {
        if (typeof carry.options[id] === 'boolean') el(id).checked = carry.options[id];
      }
    }
    await lookAt(carry.paths.map(String));
    if (typeof carry.level === 'string' && carry.level !== el('level').value && [...el('level').options].some((o) => o.value === carry.level)) {
      el('level').value = carry.level;
      el('level').dispatchEvent(new Event('change', { bubbles: true }));
    }
    // The settings tab that was open (it only matters where the tabs show).
    if (carry.tabs && typeof carry.tabs === 'object') {
      if (['level', 'what'].includes(carry.tabs.make)) makeTabs.set(carry.tabs.make);
      if (['inside', 'unpacking'].includes(carry.tabs.open)) openTabs.set(carry.tabs.open);
    }
    if (carry.result && looked && !busy) {
      finished = carry.result.finished;
      if (carry.result.mode === 'check') renderCheck(finished); else renderDone(carry.result.mode, finished);
    }
  } catch (err) { /* nothing to put back; the start screen is there */ }
}
restore();
