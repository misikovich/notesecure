# Contributing to NoteClean

Thanks for helping. This page covers how to name branches and commits and what
a pull request needs. For the layout, commands and code conventions, read
[AGENTS.md](AGENTS.md) first. It applies to people as well as agents.

## Before you start

```sh
npm install
npx playwright install chromium
npm run dev        # http://127.0.0.1:5173
```

Keep the [security rules](SECURITY.md) in mind: no network access, no
telemetry and no third-party runtime dependencies. The `.nce` vault format and
the sync protocol must stay compatible with 1.2.x.

## Branches

Branch names follow [Conventional Branch 1.1.0](https://conventionalbranch.org/):
`<type>/<description>`.

| Type | Use it for |
|---|---|
| `feat/` (or `feature/`) | A new feature or a visible change in behaviour |
| `fix/` (or `bugfix/`) | A bug fix |
| `hotfix/` | An urgent fix for a released version |
| `release/` | Preparing a release, e.g. `release/v2.1.0` |
| `chore/` | Everything else: docs, tests, tooling, dependencies |

The description uses lowercase letters, digits and hyphens. Dots are allowed
for versions. No uppercase, underscores, spaces, or hyphens and dots at the
start, at the end or next to each other. Add the issue number when there is
one.

```
feat/graph-path-search
fix/issue-42-sync-timeout
chore/contributing-guide
release/v2.1.0
```

`main` is the only long-lived branch. Agents name branches by what the change
does, not by who made it, so use the types above rather than `claude/` or
`codex/`.

## Commits

Commit messages follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<optional scope>): <summary>

<optional body: what changed and why>

<optional footers>
```

**Types:** `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`,
`build`, `ci`, `chore`, `revert`.

**Scopes** name the area touched: `core`, `vault`, `sync`, `ui`, `notes`,
`graph`, `sheets`, `settings`, `i18n`, `desktop`, `android`, `e2e`, `tools`.
Leave the scope out when a change spans several areas.

Write the summary in the imperative, in lowercase, with no full stop, and keep
it under about 72 characters. Say what the user gets, not which function moved:

```
feat(graph): show how two people are connected
fix(sync): resume a transfer after the phone sleeps
docs: add contributing guide
```

A change that breaks compatibility gets a `!` after the type or scope and a
`BREAKING CHANGE:` footer that explains the migration. For the vault format or
the sync protocol this needs a very good reason (see above).

## Pull requests

One pull request does one thing. Before you open it, run:

```sh
npm test
npm run test:e2e
npm run check
```

**Title.** Use the commit format, e.g. `fix(sync): resume a transfer after the
phone sleeps`. The title becomes the commit message on main when the pull
request is squashed.

**Description.** A reviewer should understand the change without reading the
diff. Write it in this order:

1. **What was wrong or missing, and for whom.** Start with the problem in
   plain words, not with a list of files.
2. **What the change does.** Describe the result as a user sees it, then any
   important implementation choices.
3. **Pictures** of the change, if it touches the UI (see below).
4. **Verification.** The commands you ran with their results, what you
   checked by hand, and what you could not test (for example the real
   WebView2 exe or an Android device).

### UI changes need pictures

A pull request that changes anything visible must include at least one image
of the result in the description. This covers layout, styles, icons, text,
motion and new screens. Without one, the pull request is not ready for review.

- Show the screen as it looks after the change. Add a "before" image when the
  difference is not obvious.
- If colours or contrast changed, show the dark and light themes.
- If the layout changed, also show a phone width (about 400 px) or the
  Android layout (`body.android`).
- For motion, attach a short animated WebP or GIF, or a video.
- Use sample data, never a real vault.

Take the pictures from the dev server with Playwright or the browser.
[`tools/readme-media.cjs`](tools/readme-media.cjs) shows how to create a vault
and fill it with sample data from a script.

To attach the images, drag them into the description on GitHub. From the
command line, which is what agents use, upload them with:

```sh
tools/pr-media.sh after.png before.png
```

It pushes the files to the `pr-media` branch, never to main, and prints
Markdown image links to paste into the description.

### Rules for agents

AI agents follow everything above, and also:

- Read this file and [AGENTS.md](AGENTS.md) before your first commit.
- Never open a pull request that changes the UI without an image of the
  change. If you can't render the UI, say so in the description and mark the
  pull request as a draft.
- Say in the description what you did not verify.
- End the description with the model and tool that made the change, e.g.
  `Created with Claude Opus 5.5 in Claude Code.`
