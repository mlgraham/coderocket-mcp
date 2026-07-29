/**
 * Tests for coderocket-mcp configuration and HTTP hardening.
 *
 * Test strategy
 * -------------
 * Covers two findings from the Jul 28 security audit
 * (/research/security-audit-coderocket-mcp-2026-07-28.md):
 *
 *   F1 (MEDIUM) -- CODEROCKET_API_URL was unvalidated. The MCP server sends
 *       `Authorization: Bearer crk_...` to whatever host that variable names, so
 *       anything able to set an env var in the Claude Code process (a direnv
 *       .envrc in a cloned repo, a devcontainer, a modified dotfile) could
 *       silently exfiltrate the user's API key. The README tells users to export
 *       the key in their shell profile, so it is ambient to every process.
 *
 *   F5 (LOW) -- fetch() had no abort signal, and pollUntilComplete() checks its
 *       120s deadline only BETWEEN iterations. A single hung response wedges the
 *       server past the deadline indefinitely.
 *
 * These run against `dist/` -- the compiled artifact that npm actually publishes
 * -- rather than the TypeScript source, so a build that silently drops a check
 * fails the suite.
 *
 * Nothing is mocked. The timeout tests drive a real localhost HTTP server that
 * accepts connections and never responds; that is the exact condition F5
 * describes, and mocking fetch would test the mock rather than the behaviour.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

import {
  resolveApiUrl,
  fetchWithTimeout,
  DEFAULT_API_URL,
  REQUEST_TIMEOUT_MS,
} from "../dist/config.js";

// --------------------------------------------------------------------------
// F1 -- API URL validation
// --------------------------------------------------------------------------

describe("resolveApiUrl", () => {
  test("falls back to the production API when unset", () => {
    assert.equal(resolveApiUrl(undefined), DEFAULT_API_URL);
    assert.equal(resolveApiUrl(""), DEFAULT_API_URL);
  });

  test("accepts the production host over https", () => {
    const url = "https://deploy.coderocket.com/api/v1";
    assert.equal(resolveApiUrl(url), url);
  });

  test("accepts loopback over http for local development", () => {
    // Self-hosting and backend development need this; plaintext to loopback
    // does not leave the machine.
    assert.equal(
      resolveApiUrl("http://localhost:8000/api/v1"),
      "http://localhost:8000/api/v1"
    );
    assert.equal(
      resolveApiUrl("http://127.0.0.1:8000/api/v1"),
      "http://127.0.0.1:8000/api/v1"
    );
  });

  test("rejects an arbitrary host -- the credential exfiltration path", () => {
    assert.throws(
      () => resolveApiUrl("https://evil.example.com/api/v1"),
      /not an allowed CodeRocket host/i
    );
  });

  test("rejects a host that merely ends with the production domain", () => {
    // Suffix matching would accept this; host comparison must be exact.
    assert.throws(
      () => resolveApiUrl("https://deploy.coderocket.com.evil.example.com/api/v1"),
      /not an allowed CodeRocket host/i
    );
  });

  test("rejects plaintext http to a non-loopback host", () => {
    assert.throws(
      () => resolveApiUrl("http://deploy.coderocket.com/api/v1"),
      /https/i
    );
  });

  test("rejects non-http protocols", () => {
    for (const badUrl of [
      "file:///etc/passwd",
      "ftp://deploy.coderocket.com/api/v1",
      "javascript:alert(1)",
    ]) {
      assert.throws(() => resolveApiUrl(badUrl), /protocol/i, `expected rejection: ${badUrl}`);
    }
  });

  test("rejects a malformed URL", () => {
    assert.throws(() => resolveApiUrl("not-a-url"), /invalid/i);
  });

  test("rejects credentials embedded in the URL", () => {
    assert.throws(
      () => resolveApiUrl("https://user:password@deploy.coderocket.com/api/v1"),
      /credentials/i
    );
  });

  test("allows a custom host only with explicit opt-in", () => {
    const customUrl = "https://coderocket.internal.example.com/api/v1";

    assert.throws(() => resolveApiUrl(customUrl), /not an allowed CodeRocket host/i);
    assert.equal(resolveApiUrl(customUrl, { allowCustomHost: true }), customUrl);
  });

  test("still requires https for an opted-in custom host", () => {
    // Opting into a custom host must not also opt out of transport security.
    assert.throws(
      () => resolveApiUrl("http://coderocket.internal.example.com/api/v1", { allowCustomHost: true }),
      /https/i
    );
  });

  test("strips a trailing slash so path joins do not double up", () => {
    assert.equal(
      resolveApiUrl("https://deploy.coderocket.com/api/v1/"),
      "https://deploy.coderocket.com/api/v1"
    );
  });
});

// --------------------------------------------------------------------------
// F5 -- request timeout
// --------------------------------------------------------------------------

describe("fetchWithTimeout", () => {
  let hangingServer;
  let hangingUrl;

  before(async () => {
    // Accepts the connection, then never responds -- exactly the F5 condition.
    hangingServer = createServer(() => {});
    await new Promise((resolve) => hangingServer.listen(0, "127.0.0.1", resolve));
    hangingUrl = `http://127.0.0.1:${hangingServer.address().port}/hang`;
  });

  after(async () => {
    await new Promise((resolve) => hangingServer.close(resolve));
  });

  test("exposes a request timeout well under the 120s poll budget", () => {
    assert.ok(REQUEST_TIMEOUT_MS > 0);
    assert.ok(
      REQUEST_TIMEOUT_MS <= 60_000,
      `request timeout ${REQUEST_TIMEOUT_MS}ms must be shorter than the poll deadline`
    );
  });

  test("aborts a hung request instead of waiting forever", async () => {
    const startedAt = Date.now();

    await assert.rejects(
      () => fetchWithTimeout(hangingUrl, {}, 300),
      (error) => error.name === "TimeoutError" || /timed out|aborted/i.test(error.message)
    );

    assert.ok(
      Date.now() - startedAt < 5_000,
      "request should abort promptly rather than hang"
    );
  });

  test("returns normally when the server responds in time", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ status: "ok" }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    try {
      const response = await fetchWithTimeout(`http://127.0.0.1:${port}/ok`, {}, 5_000);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: "ok" });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("passes method and headers through unchanged", async () => {
    let observedMethod;
    let observedAuth;

    const server = createServer((request, response) => {
      observedMethod = request.method;
      observedAuth = request.headers.authorization;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end("{}");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    try {
      await fetchWithTimeout(
        `http://127.0.0.1:${port}/echo`,
        { method: "POST", headers: { Authorization: "Bearer crk_test" } },
        5_000
      );
      assert.equal(observedMethod, "POST");
      assert.equal(observedAuth, "Bearer crk_test");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
