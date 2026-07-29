/**
 * Configuration resolution and hardened HTTP for the CodeRocket MCP server.
 *
 * Split out of index.ts so the security-relevant checks are testable in
 * isolation. See /research/security-audit-coderocket-mcp-2026-07-28.md
 * (findings F1 and F5).
 */

export const DEFAULT_API_URL = "https://deploy.coderocket.com/api/v1";

/**
 * Hosts the server will send a `crk_` bearer token to without an explicit
 * opt-in. Compared by exact hostname match -- suffix matching would accept
 * `deploy.coderocket.com.attacker.example`.
 */
const ALLOWED_HOSTS = new Set(["deploy.coderocket.com"]);

/** Loopback may use plaintext http: the traffic never leaves the machine. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Per-request timeout. Must stay well below the 120s polling deadline in
 * index.ts, which is only evaluated between iterations -- without this, one
 * hung response wedges a poll loop past its budget indefinitely.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export interface ResolveApiUrlOptions {
  /**
   * Permit a host outside ALLOWED_HOSTS (self-hosted or enterprise backends).
   * Driven by CODEROCKET_ALLOW_CUSTOM_API_URL=1. Requiring a second, explicitly
   * named variable means a single stray env var cannot silently redirect
   * credentials -- the operator has to say what they mean.
   */
  allowCustomHost?: boolean;
  /** Sink for the custom-host warning. Defaults to stderr. */
  warn?: (message: string) => void;
}

/**
 * Validate CODEROCKET_API_URL and return it normalised.
 *
 * The MCP server attaches `Authorization: Bearer crk_...` to every request it
 * sends here, so an unvalidated value is a credential exfiltration primitive:
 * anything that can set an env var in the Claude Code process (a direnv
 * `.envrc` in a cloned repo, a devcontainer, CI config, an edited dotfile)
 * could redirect the user's API key to a host of its choosing.
 *
 * @throws ConfigurationError if the value is unusable or unsafe.
 */
export function resolveApiUrl(
  rawUrl: string | undefined,
  options: ResolveApiUrlOptions = {}
): string {
  if (!rawUrl) {
    return DEFAULT_API_URL;
  }

  // stderr, never stdout: stdout carries the MCP JSON-RPC stream.
  const warn = options.warn ?? ((message: string) => console.error(message));

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConfigurationError(
      `Invalid CODEROCKET_API_URL: ${rawUrl!} is not a valid URL. ` +
        `Expected something like ${DEFAULT_API_URL}`
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ConfigurationError(
      `Invalid CODEROCKET_API_URL protocol "${parsed.protocol}". Only https (or http on localhost) is supported.`
    );
  }

  if (parsed.username || parsed.password) {
    throw new ConfigurationError(
      "CODEROCKET_API_URL must not embed credentials. Provide the API key via CODEROCKET_API_KEY instead."
    );
  }

  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname);

  if (parsed.protocol !== "https:" && !isLoopback) {
    throw new ConfigurationError(
      `CODEROCKET_API_URL must use https (got "${parsed.protocol}//" for host "${parsed.hostname}"). ` +
        "Plaintext http would expose your API key in transit."
    );
  }

  if (!ALLOWED_HOSTS.has(parsed.hostname) && !isLoopback) {
    if (!options.allowCustomHost) {
      throw new ConfigurationError(
        `"${parsed.hostname}" is not an allowed CodeRocket host. Your API key would be sent there. ` +
          "If this is an intentional self-hosted backend, set CODEROCKET_ALLOW_CUSTOM_API_URL=1."
      );
    }
    warn(
      `[coderocket-mcp] WARNING: sending API credentials to non-default host "${parsed.hostname}" ` +
        "(CODEROCKET_ALLOW_CUSTOM_API_URL=1). Unset it if you did not intend this."
    );
  }

  // Normalise: drop trailing slashes so `${API_URL}${path}` cannot double up.
  return parsed.href.replace(/\/+$/, "");
}

/**
 * fetch() with a hard per-request deadline.
 *
 * Node's fetch has no default timeout, so a server that accepts a connection
 * and never responds leaves the request pending forever.
 */
export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<Response> {
  return await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
}
