# Security policy

## Report a vulnerability

Please report it privately, not in a public issue: open a
[private security advisory](https://github.com/korvyashka/geam/security/advisories/new) on GitHub
(the repo's **Security** tab, then **Report a vulnerability**).

Say what you found, how to reproduce it, and what an attacker gains. You will get an answer as soon as possible.
A fix comes in a new release, and the advisory is published with it, crediting you if you wish.

## Supported versions

Only the latest release gets security fixes.

## What geam guards against

The branch under review is not trusted; you and your Claude session are. geam listens on `127.0.0.1` only,
needs a token for every request, and mounts your code read-only. Prompt injection from reviewed code is made
harder, not impossible. The full threat model, and what was checked: [docs/security.md](docs/security.md).
