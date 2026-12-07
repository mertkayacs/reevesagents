# Security Policy

## Supported Versions

Security fixes target the current `2.x` release line.

## Reporting A Vulnerability

Please do not open a public issue for a suspected vulnerability.

Send the report through GitHub private vulnerability reporting for this repository when it is available. If private reporting is not available, email the repository owner listed on GitHub.

Include:

- Affected version or commit.
- Reproduction steps.
- Expected and actual behavior.
- Any local state, environment variables, or provider CLI details needed to reproduce.

Do not include provider API keys, provider tokens, SSH keys, or private workspace files.

## Project Boundaries

ReevesAgents is a local tmux-first tool. The stable package should not:

- Store provider credentials.
- Start background services.
- Bind Web UI outside loopback.
- Write provider MCP config without an explicit `reevesagents attach` action.

## Suspicious comments

If you see a comment that asks you to run a command, download a file, or visit a shortened link, do not follow it. Report it with **Report content** on the comment, or tell me through **Report a vulnerability**. Comments like that are removed automatically.
