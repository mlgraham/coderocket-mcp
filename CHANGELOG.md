# Changelog

All notable changes to `@mlgraham/coderocket-mcp` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Note on versioning:** this npm package and the
> [`coderocket-plugin`](https://github.com/mlgraham/coderocket-plugin) Claude Code plugin are
> two separately distributed artifacts with **independent version lines**. The plugin pins an
> exact version of this package in its `.mcp.json`; the two version numbers are not expected to
> match, and forcing them equal would require a fake bump to one whenever only the other changes.

## [1.0.2] - 2026-07-28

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
- `npm test` script, and a `prepublishOnly` hook so no publish can skip the build or the tests.
- **`LICENSE` file (MIT).** The package had declared MIT since 1.0.0 while shipping no license
  text, so it granted no actual rights. It is now included in the published tarball.
- **`README.md`.** Versions 1.0.0 and 1.0.1 declared a README in `files` that did not exist, so
  the npm page for this package was blank for five months — no mention that an API key is
  required, or how to set one. The README now leads with the fact that **Claude Code never
  prompts for the key**, which was the most common reason installs appeared to do nothing.
- **`CHANGELOG.md`,** now shipped in the tarball rather than only living in the repository.

### Changed

- **The source is now public at
  [mlgraham/coderocket-mcp](https://github.com/mlgraham/coderocket-mcp)** (audit F4). `repository`,
  `homepage`, and `bugs` previously pointed at a private repository that returned 404, so the
  published package advertised source nobody could audit and provenance could not be attested.
- Releases are published from CI via npm Trusted Publishing (OIDC). No publish token exists.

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

[1.0.2]: https://github.com/mlgraham/coderocket-mcp/releases/tag/v1.0.2
[1.0.1]: https://www.npmjs.com/package/@mlgraham/coderocket-mcp/v/1.0.1
[1.0.0]: https://www.npmjs.com/package/@mlgraham/coderocket-mcp/v/1.0.0
