---
name: publish-app
description: Build microfactory as an artifact — a page that asks for no access to a computer — and publish it. Two pages exist — the LIVE page that stands beside a chat (compiled from the folder as it is, the person's own private artifact) and the SHAREABLE page (a public link with the starter application, exactly a commit). Use when the user asks to compile, build, publish, ship or update the page, the artifact, or the link for other people.
---

# Publish the page

microfactory's viewer is published as a Claude **artifact**: a page that
runs with no computer behind it and asks for no access to one (its only
capability is `downloads`, for Export). There are two such pages, each
ALWAYS an artifact of its own. Which one the user means:

- "the page", "update it", "show me", anything said while working on a
  cell beside a chat → **the live page**;
- "share", "a link for others", "the public page" → **the shareable
  page**.

Never publish one to the other's address. A record is wrong if the two
addresses are the same: stop and say so.

## The live page (beside a chat)

Built from the working tree as it is — every application in
`applications/`, also those git ignores (all but the demo are kept out of
the repository). It is only ever the person's OWN private artifact.

1. `node scripts/live.mjs [<application> …]` — runs the loops with no
   viewer, and when they all end `DONE`, builds `dist/live/` and prints
   the publish call as JSON after the word `PUBLISH`. A loop that fails
   builds nothing: fix it first. (`--no-run` builds without running, for
   a change no step can see.)
2. Call the **Artifact** tool with exactly the printed arguments.
   - The first time there is no `url`: it makes a new private artifact.
     Write the address it returns to `artifact.local.json` (untracked)
     as `{"live": {"url": "<the address>"}}`, keeping what is there.
   - Every later time the call names that `url` and, as `files`, only
     what changed since the last publish (`null` removes a file that is
     gone). If the tool refuses a path it has not seen in this
     conversation, list the artifact's files once (`list_files`) and
     publish again. A conflict: read the artifact, publish again; never
     `force`.
3. `node scripts/live.mjs --published` — notes that this build is what
   is published, so the next one sends only what changed.
4. Tell the user in a line or two what changed. Never make this page
   public or tell the user it is safe to: it carries everything in
   `applications/`.

`dist/live-report.txt` lists what went in, and what was left in the
folder because a page cannot carry it (STEP sources, photos).

## The shareable page (a link for anyone)

A page to give to other people: the starter application named in
`artifact.json` (`"starter"`), for anybody to watch, run and rearrange
in their own browser. No assistant. The repository names no artifact:
whoever publishes one keeps its address in their own, untracked
`artifact.local.json` as `"share": {"url"}`.

1. **Check**: `./scripts/check.sh` must end `check: OK`.
2. **Build**: `node scripts/build-artifact.mjs --share` → `dist/share/`.
   It is REFUSED unless the working tree is exactly its commit (no
   carried file changed, no untracked `viewer/*.js`): the link goes to
   anyone, so commit first. `--dirty` builds anyway, for trying out —
   never publish a build stamped `+dirty`. **Read
   `dist/share-report.txt` before publishing**: everything in it is
   given away. Only tracked files go in; of `applications/` only the
   starter; a mesh only when every byte of it is geometry. Never work
   around a refusal of the build to get a file in.
3. **Publish** from `dist/share/publish.json`: `file_path`, `files`,
   `title`, `description` and `capabilities` exactly as given.
   - `artifact.local.json` has `"share": {"url"}`: a new version of
     that artifact — pass the `url` (read it once first, `action:
     "read"`), no `icon`.
   - No record: the first publish (pass `icon`, no `url`), then write
     the address to `artifact.local.json` as `"share": {"url": "<the
     address>"}`, keeping what is there. Commit nothing.
   - If the artifact is already public, a new version changes what
     everyone with the link sees: say so and get the user's yes first.
4. **Tell the user**: the link and the commit (`build.commit`); that a
   newly published artifact is private until they share it from the
   artifact's own Share menu — this tool cannot; that visitors' changes
   stay in their own browser and Export is how they keep them.

## What cannot be checked here

The hosted frame — its restrictions, the real `downloads` — exists only
on the published page. `test/share.test.mjs` covers both builds, the
page engine over the built pack and a step run to its end on it. After a
first publish, and after a change to `viewer/share.js` or the
`viewer/page-*.js` modules, open the link (or ask the user to): the
scene loads, a step runs to "step done", Export saves a file.
