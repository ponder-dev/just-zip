---
name: justzip
description: "Make zip archives that open cleanly on anyone's machine, and safely unpack, list or check zip and tar archives, with Just Zip (`justzip`), PonderDev's free command line and app. Use when the user wants to zip a folder or some files to send, unzip or extract a download, see what's inside an archive before opening it, or find out whether a download is complete or damaged: \"zip this folder for my client\", \"unzip this\", \"what's in this zip\", \"extract this tar.gz\", \"is this download corrupt\", \"the zip I sent won't open on Windows\". Leaves out .DS_Store and __MACOSX, keeps non-English names intact, and refuses entries that try to write outside the folder. Runs entirely on the user's machine. Covers checking it's installed, the four verbs, reading its JSON result, and reporting back."
---

# Archives with Just Zip

**Just Zip** (`justzip`) makes zip files that open cleanly on any machine, and
unpacks, lists or checks the ones the user is sent. It is PonderDev's free
tool: page https://ponderdev.com/justzip, source `ponder-dev/just-zip`. Use it
instead of `zip`, `unzip` or `tar` by hand: without being asked it leaves out
the junk one system leaves behind (`.DS_Store`, `__MACOSX`), marks names
outside ASCII as UTF-8 so they aren't mangled, switches to zip64 when a file
needs it, reports names Windows won't accept, and refuses any entry that tries
to write outside the folder it's unpacked into.

## Is it installed?

    command -v justzip && justzip --version

If not, the command line installs with `npm install -g @ponderdev/justzip`
(Node 22 or newer). It needs nothing else. Ask before installing anything.

`justzip --help` and `justzip --describe` only print, so they're safe to run.

## The four verbs

    justzip make ~/Projects/report --json
    justzip extract ~/Downloads/photos.zip --json
    justzip list ~/Downloads/photos.zip --json
    justzip check ~/Downloads/photos.zip --json

- **`make <files or folders>...`** writes `name.zip` beside the first input,
  named after it (several loose inputs: named after their folder), then
  `name 2.zip` if that's taken. `-o path.zip` writes somewhere else; it
  refuses a path that exists. `--level store|fast|normal|small` (default
  normal; `--store` and `--smallest` are short for the ends). Photos and video
  are stored rather than compressed again, so they go fast. Symbolic links are
  not followed, and are reported. `--portable-names` rewrites names Windows
  can't take instead of only warning; use it when the archive is going to a
  Windows user and a warning came back.
- **`extract <archive>`** unpacks `.zip`, `.tar.gz`/`.tgz` and `.tar` into a
  new folder beside the archive, named after it (`name 2` if that's taken).
  `-o folder` names it instead; that folder must not exist yet. It never
  unpacks into an existing folder. It does not read `.7z` or `.rar`; say so
  and suggest another tool rather than guessing.
- **`list <archive>`** shows every entry and marks the ones extract would
  refuse. Use it first on an archive from somewhere the user doesn't trust.
- **`check <archive>`** reads every byte and, in a zip, checks each file
  against its stored checksum: the answer to "did this download finish". A tar
  has no checksums, so for a tar it proves only that it reads to the end.
  Entries it cannot read (password protected, links, an unsupported method) are
  named under `unchecked` and are never counted as checked: the exit is 3, not
  0, so an `ok` means every entry was read.

On every verb: `--dry-run` (make, extract) says what would happen and writes
nothing; `--keep-junk` (make, extract) keeps `.DS_Store` and the rest; `--quiet` silences
everything but errors. A name starting with a dash goes after `--`.

## Read the result

With `--json`, stdout is JSON lines: one `result` line (or an `error` line),
then a `done` line, whatever happened. The result says `action` and, by verb:
make gives `archive`, `entries`, `bytes`, `zip64`; extract gives `folder`,
`files`, `directories`; list gives `entries` (each with `name`, `size`,
`safe`); check gives `checked` and `problems`. Make and extract also give
`skipped` and `warnings`, each item with a `name` and why.

Exit codes: 0 done; 3 partly done, the same for make, extract and check:
written (or read) but with some entries refused, left out (duplicate or unsafe
name, link, unreadable file) or not checked, each named in `skipped`,
`unchecked` or an `error` line; 2 a usage mistake or an
output that already exists, nothing started; 1 failed, or `check` found
damage; 129, 130 or 143 stopped by a signal, part files removed.
3 is also a tar with no end marker (`extract`, `list`, `check`).

## Report back

Give the archive or folder path in full and how many entries went in or came
out. Name anything skipped or warned about, in plain words: an entry refused
for trying to escape the folder is worth saying clearly, since it can mean the
archive was made to cause harm. For `check`, say plainly whether it's whole.
Nothing is uploaded by Just Zip; don't send or upload anything yourself unless
the user asks.
