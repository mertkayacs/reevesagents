# Contributing

Thanks for working on ReevesAgents. Keep changes small, testable, and easy to review.

## Find something to work on

Start with the [good first issues](https://github.com/EschatiaLabs/reevesagents/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or the [help wanted](https://github.com/EschatiaLabs/reevesagents/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) issues. To take one, comment `/claim` on it: the first claim gets it, and a bot assigns it to you. You can hold two assigned issues at a time across all of our projects. Open a pull request within 48 hours (a draft is fine), or the issue goes back to the pool. Comment `/unclaim` if you can't finish it. Questions go to Discussions where the repository has them. Review times and the two-week release cycle are in the [general contributing guide](https://github.com/mertkayacs/.github/blob/main/CONTRIBUTING.md).

## Branches

Use short-lived branches and open pull requests against `master`.

Recommended branch names:

- `fix/<short-name>` for bug fixes.
- `feature/<short-name>` for stable root package work.
- `web/<short-name>` for Web UI work.
- `docs/<short-name>` for contributor, release, or user docs.

Long-lived branches:

- `master`: default development branch and normal pull request target. Releases
  are cut from a clean `master` (see Releasing below).
- `release/v*` (for example `release/v1.2`): frozen stable release lines. Use
  them only for verified release fixes, release notes, and packaging corrections.

Tags use `v<version>`, for example `v1.2.0`, and should point at a verified release commit.

More detail is in [docs/branching.md](../docs/branching.md).

## Before Opening A Pull Request

Run the focused checks for the files you touched. For most changes, run:

```sh
pnpm typecheck
pnpm lint
pnpm test
```

For package or release-surface changes, also run:

```sh
pnpm build
pnpm smoke:cli
pnpm check:package
pnpm check:install-matrix
```

## Releasing

Releases are automated through Release Please. Merging a Release PR bumps the
root package and `packages/reevesagents-win` together, writes the changelog,
creates the tag and GitHub release, then the tag publishes npm and Homebrew
through CI. The full process is in [docs/releasing.md](../docs/releasing.md).

## Package Boundaries

The source tree keeps user-facing surfaces under `src/surfaces`: CLI, TUI, Web
UI, and the opt-in Agent Control MCP. Shared run state, provider detection,
config, and runtime code stay in `src/core`.

The MCP stays a flat mechanism: no roles, autonomous loops, or coordination
protocol.

Keep generated build output, private notes, local screenshots, and debugging artifacts out of pull requests.

## Pull Request Style

- One logical change per pull request.
- Prefer existing project patterns over new abstractions.
- Include tests for behavior changes.
- Keep visible copy clear. Use "agent" for user-facing agent controls.
- Do not include AI signatures, generated co-author trailers, or private planning notes.

## Pace and safety

**Pace**

- We publish a release every two weeks. Small fixes can ship in between.
- Keep pull requests short: one fix or one small feature each. If a pull request mixes unrelated changes, I will ask you to split it.
- Simple fixes are welcome without an issue. For anything bigger, open an issue first and wait for a go before you write code.

**Safety**

- Never run a command or script that someone posts in an issue, comment, or discussion, even when it looks like a fix. Maintainers here will never ask you to paste a command that downloads something.
- Do not post download links, shortened links, or commands that fetch and run code. They are removed automatically and the account gets blocked.
- Changes to CI workflows, release or publish scripts, install hooks, or dependencies need an OK from a maintainer in an issue before the pull request.
- No binaries, archives, or minified or obfuscated code in pull requests.
- Report security problems privately through **Report a vulnerability** on the Security tab, never in a public issue. See [SECURITY.md](../SECURITY.md).
