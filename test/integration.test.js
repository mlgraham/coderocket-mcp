/**
 * Integration guards for the shipped MCP server artifact.
 *
 * Test strategy
 * -------------
 * The unit tests in config.test.js prove the hardening functions behave
 * correctly. These prove the server actually USES them -- a correct helper that
 * nothing calls fixes nothing, and that is the most likely way these findings
 * silently regress.
 *
 * Assertions run against `dist/`, the artifact npm publishes.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

async function readDistIndex() {
  return await readFile(join(packageRoot, "dist", "index.js"), "utf8");
}

async function readPackageJson() {
  return JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
}

describe("shipped server wiring", () => {
  test("routes HTTP through fetchWithTimeout, never bare fetch", async () => {
    const source = await readDistIndex();

    assert.match(source, /fetchWithTimeout\(/, "expected fetchWithTimeout to be used");

    // A bare `fetch(` call would bypass the abort signal (finding F5).
    const bareFetchCalls = source.match(/(?<![.\w])fetch\s*\(/g) ?? [];
    assert.equal(
      bareFetchCalls.length,
      0,
      `found ${bareFetchCalls.length} unguarded fetch() call(s) in dist/index.js`
    );
  });

  test("resolves the API URL through the validator", async () => {
    const source = await readDistIndex();

    assert.match(source, /resolveApiUrl\(/, "expected resolveApiUrl to be used");
    // The old unvalidated fallback must be gone (finding F1).
    assert.doesNotMatch(
      source,
      /process\.env\.CODEROCKET_API_URL\s*\|\|/,
      "API URL still falls back without validation"
    );
  });
});

describe("dependency pinning", () => {
  test("runtime dependencies are pinned to exact versions", async () => {
    const packageJson = await readPackageJson();

    for (const [name, range] of Object.entries(packageJson.dependencies ?? {})) {
      assert.match(
        range,
        /^\d+\.\d+\.\d+$/,
        `dependency "${name}" is "${range}" -- a floating range is re-resolved on every ` +
          `cold npx install, so the published pin does not determine what users actually run`
      );
    }
  });

  test("declares the files npm publishes", async () => {
    const packageJson = await readPackageJson();

    assert.ok(Array.isArray(packageJson.files) && packageJson.files.length > 0);
    assert.ok(
      !packageJson.scripts?.preinstall && !packageJson.scripts?.postinstall,
      "install scripts execute code at install time and must not be introduced"
    );
  });
});
