# Changelog

All notable changes to `@mlgraham/coderocket-mcp` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Note on versioning:** this npm package and the
> [`coderocket-plugin`](https://github.com/mlgraham/coderocket-plugin) Claude Code plugin are
> two separately distributed artifacts with **independent version lines**. The plugin pins an
> exact version of this package in its `.mcp.json`; the two version numbers are not expected to
> match, and forcing them equal would require a fake bump to one whenever only the other changes.

## [1.0.2] - Unreleased

Security and reliability hardening from the 2026-07-28 audit. No behavioural change for
correctly configured users, and no breaking changes to any tool signature.

### Security

- **Validate `CODEROCKET_API_URL` instead of trusting it** (audit F1). Every request carries
  `Authorization: Bearer crk_...`, so an unvalidated value let anything able to set an
  environment variable in the host process redirect a user's API key to an arbitrary host.
  The server now enforces an exact-hostname allowlist, requires HTTPS off loopback, rejects
  non-HTTP(S) protocols and URLs with embedded credentials, and **fails closed** — a bad value
  exits at startup rather than starting up and leaking.

  Pointing at a self-hosted backend now requires explicitly setting
  `CODEROCKET_ALLOW_CUSTOM_API_URL=1`, which also prints a warning naming the host. This is the
  only change that can affect an existing setup: a custom `CODEROCKET_API_URL` that previously
  worked silently now needs that second variable.

- **Pin dependencies to exact versions** (audit F2). `@modelcontextprotocol/sdk` moved from the
  floating range `^1.0.4` to an exact `1.30.0`. A floating range is re-resolved by `npx` on every
  cold install, so the version recorded in the plugin manifest never determined what users
  actually ran.

  Regenerating the lockfile as part of this cleared **8 advisories (5 high)** in the transitive
  tree — `path-to-regexp`, `qs`, `body-parser`, `ip-address`, `hono`, `fast-uri`. The committed
  lockfile, not the manifest, was pinning the vulnerable versions. None were reachable in
  practice: this server uses stdio transport and never instantiates the HTTP stack those
  advisories concern.

### Fixed

- **Add a 30s per-request timeout** (audit F5). Node's `fetch` has no default timeout, and the
  deploy/generation polling loop checked its 120s deadline only *between* iterations, so a single
  hung response could wedge a poll past its budget indefinitely.

### Added

- First test suite for this package — 20 tests covering URL validation, request timeouts,
  dependency pinning, and the wiring that connects them. Runs on `node:test` (built into Node
  18+), so it adds no dependencies. Tests execute against the compiled `dist/` output rather than
  the TypeScript source, so a build that drops a check fails the suite.
- `npm test` script.

## [1.0.1] - 2026-03-07

### Fixed

- Corrected setup guidance: the API key must be exported to a shell profile **before** starting
  Claude Code. The server reads `CODEROCKET_API_KEY` once at startup, so a running session never
  picks up a newly set key.

## [1.0.0] - 2026-03-02

### Added

- Initial release. MCP server wrapping the CodeRocket Deploy API with 9 tools:
  `deploy_repo` (async polling), `create_pr`, `list_repos`, `repo_details`, `list_reviews`,
  `get_review`, `account_status`, `generation_feedback`, `health_check`.
- stdio transport. An HTTP transport was attempted and reverted: Claude Code's HTTP MCP client
  always enables an OAuth provider, and without full OAuth 2.0 (authorization endpoint, token
  endpoint, RFC 7591 dynamic registration) the connection dies with zero tools.

[1.0.2]: https://github.com/mlgraham/coderocket-plugin/releases
[1.0.1]: https://www.npmjs.com/package/@mlgraham/coderocket-mcp/v/1.0.1
[1.0.0]: https://www.npmjs.com/package/@mlgraham/coderocket-mcp/v/1.0.0
