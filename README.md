# Just Zip

Make an archive the other person can actually open, and open the ones you are
sent. It all happens on your own machine: nothing is uploaded. The command line
makes no network connection of any kind. The window makes none either; the only
thing that leaves it is a link opened in your own browser, and only when you
click one (a page on the PonderDev site, or the page for reporting a
translation mistake).

Mac, Windows and Linux, plus a command line.

## What it is actually for

Not compression. Every operating system has had a "compress" item in a menu for
twenty years. The thing that goes wrong with archives is not that they are too
big, it is that **the one you sent does not open cleanly on a machine that is
not yours**, and that is everything around the compression rather than the
compression itself.

So, without being asked:

- **The junk is left out.** A zip made in the Finder carries a parallel
  `__MACOSX` tree and a `.DS_Store` per folder. On Windows that is either
  clutter or a set of mysterious files beginning with `._`, one per real file.
  None of it is your data. It is left out of what you make and out of what you
  unpack, in both directions, and named in the report rather than dropped
  silently.
- **Names outside ASCII survive.** An entry name is flagged as UTF-8 whenever
  it needs to be, so an accent or an emoji arrives as itself rather than as
  line drawing characters.
- **zip64 is used the moment it is needed.** Past 65535 entries, or 4GB, the
  old records cannot describe the archive. A writer that ignores that does not
  fail: it produces a file that opens, lists, and is wrong.
- **Names Windows will refuse are reported by name.** The illegal characters,
  the reserved device names, the trailing dots. You are told which file, and
  every part of the name that is a problem (the command line names every one;
  `--json` carries them all). The name is left alone unless you ask for it to be changed.

And in the other direction, an entry that tries to write outside the folder it
was unpacked into is refused and named, every time.

## What it does not do

- It writes `.zip` and nothing else, because that is what opens everywhere with
  no extra software.
- It reads `.zip`, `.tar.gz`, `.tgz` and `.tar`.
- It does not read `.7z` or `.rar`. Both would mean carrying somebody else's
  binary for three platforms, and this tool carries nothing at all.
- It does not handle passwords. An encrypted entry is refused with the reason.

## The command line

```
justzip make <file or folder>... [options]
justzip extract <archive> [options]
justzip list <archive> [options]
justzip check <archive> [options]
```

`justzip --help` for the whole of it, and `justzip --describe` for the same
facts as JSON. The result path goes to stdout so it pipes, and progress goes to
stderr. `--json` puts JSON lines on stdout and nothing else, one `result` or
`error` line per outcome and a `done` line last, so it parses; `--progress`
adds progress lines on stderr. `--dry-run` says what `make` or `extract` would
write and writes nothing. `--quiet` leaves only errors on stderr.

Exit status: 0 done, 1 failed or damaged, 2 the command line was wrong (a bad
option, an option that belongs to another verb, a missing input, a name given
with `-o` that is taken), 3 partly done, the same for `make`, `extract` and
`check`: the work was done and some entries were refused, left out (a name that
repeats another, an unsafe name, a link, a file that cannot be read) or, for
`check`, could not be checked, each one named. It is 3 too when `extract`,
`list` or `check` reads a tar with no end marker: what could be read is done,
but whether files are missing from its end cannot be told. Junk left out on purpose does
not count. `check` never says ok, or exits 0, for entries it did not read: an
archive whose entries are all password protected is 3, not 0. An archive that
is empty (0 bytes), or text saved as `.tar.gz`, is `not-an-archive` or
`damaged` in plain words, the same from `list`, `check` and `extract`. An
extraction where every entry is left out makes no folder. 129, 130 and 143 when stopped by a signal, with the
part file or half written file removed: an unpack keeps the files it had finished.

```sh
justzip make photos                       # photos.zip, beside the folder
justzip check downloaded.zip              # did that download actually finish
justzip list theirs.tar.gz                # what did they send
justzip extract theirs.tar.gz             # into a new folder beside it
```

Nothing is ever written over. An archive goes beside what went into it, an
extraction goes into a new folder beside the archive, and a name that is taken
gets counted up (`photos 2.zip`, `photos 2`). Give a name with `-o` and it
refuses rather than counting, because a name given explicitly is an
instruction. `-o -` is refused too: a zip is written by going back to fill in
each entry's sizes, so it cannot stream to stdout.

### For Claude and other assistants

The package carries an agent skill, `agents/skills/justzip/SKILL.md`, that
tells an AI assistant when to reach for Just Zip and how to drive it.
Installing the command line with `npm install -g` links it in for the
assistants set up on the machine: into Claude Code's skills folder
(`~/.claude/skills/justzip`, or under `$CLAUDE_CONFIG_DIR`), and into
`~/.agents/skills/justzip`, the shared folder that Codex, Gemini CLI, Copilot,
Cursor, OpenCode, Amp and Goose read. Updating the package updates the skill
with it. It never replaces a folder or a link that is already there, and
`npm install -g --ignore-scripts` skips it. After uninstalling, remove the
leftover links with `rm ~/.claude/skills/justzip ~/.agents/skills/justzip`.

## No dependencies, at all

This is the small one. Just Zip vendors no binaries and has no runtime
dependencies: node carries `zlib` and a CRC, the ZIP container is a handful of
short records, and a tar header is 512 bytes, so `src/engine.cjs` implements
both formats against the standard library alone.

That means `src/plan.js`, `src/engine.cjs` and `src/cli.cjs` are the whole
tool, they run on a plain node 22 with nothing installed, and the desktop app
is those three files with a window round them. Electron is the one bundled
third party component and the command line does not even carry that. See
`THIRD-PARTY-NOTICES.md`.

## How it is built

```
src/plan.js      every decision, pure, no requires, loads in node and in a
                 browser. Which names are safe, which are junk, which will not
                 survive Windows, when zip64 is needed, which file it is safe
                 to write to.
src/engine.cjs   the work. Node builtins only, no Electron. The record
                 builders at the top are pure and produce the exact bytes;
                 everything below them opens files.
src/main.cjs     the wiring, and the only file that knows Electron exists.
src/renderer/    the window.
src/cli.cjs      a wrapper round the first two rather than a second
                 implementation.
```

`plan.js` is loaded three ways: required by the engine, required by the command
line, and dropped into the page as a plain script. That is why it has no
requires in it. The sentence the window shows about a filename and the decision
the engine takes about that filename are the same function.

## Tests

```sh
npm test              # the decisions, real archives, the refusals, the CLI and its contract
npm run test:window   # boots the real window offscreen
```

`test/contract.test.cjs` holds the command line to the family's contract:
`--help`, `--version` and `--describe` answer before anything else, every
outcome under `--json` is a JSON line, the exit codes mean what they say, and
a run stopped by a signal leaves no part file. `test:window` goes through
`scripts/kit/electron.cjs`, which runs Electron with `ELECTRON_RUN_AS_NODE` taken
out of the environment, so it works the same on Windows.

The layers that matter most:

**`test/safety.test.cjs`** builds archives that genuinely contain
`../escape.txt`, confirms with the system `unzip` that they genuinely contain
it, extracts them, and then checks a canary file one level above the
destination. It fails on the filesystem changing, not on a function returning
the wrong value.

**`test/engine.test.cjs`** round-trips against the system `zip`, `unzip` and
`tar` rather than only against this tool's own reader. A writer and a reader
that share a misunderstanding agree perfectly with each other and with nobody
else, which is exactly the failure this tool exists to prevent.

## Building and releasing

```sh
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac   # dist/JustZip-mac.dmg and JustZip-mac.zip
```

`.github/workflows/release.yml` builds and tests all three platforms from the
Actions tab, drafts a release from a `v*` tag, and publishes the command line
to npm as `@ponderdev/justzip` when the draft is published. Download names
carry no version, so links on the site survive a release. Run
`./scripts/install-hooks.sh` once per checkout: its pre-push hook refuses to
move or delete a tag the remote already has, because a moved tag rebuilds the
release assets and resets their download counts.

The packaged app carries the command line, and the tool belt runs it inside
the app as plain node:

```sh
ELECTRON_RUN_AS_NODE=1 "Just Zip.app/Contents/MacOS/Just Zip" \
  "Just Zip.app/Contents/Resources/app.asar/src/cli.cjs" make photos
```

## Licence

Built with kit 1.9.0, the parts every Just tool shares (the start screen, the
run, the footer, the folder intake), from PonderDev's tools workshop. The app's
licences page and `justzip --describe` (`"kit"`) say the same.

GPL-3.0-or-later. See `LICENSE`, and `THIRD-PARTY-NOTICES.md` for the one
bundled component.
