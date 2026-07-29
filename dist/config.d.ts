/**
 * Configuration resolution and hardened HTTP for the CodeRocket MCP server.
 *
 * Split out of index.ts so the security-relevant checks are testable in
 * isolation. See /research/security-audit-coderocket-mcp-2026-07-28.md
 * (findings F1 and F5).
 */
export declare const DEFAULT_API_URL = "https://deploy.coderocket.com/api/v1";
/**
 * Per-request timeout. Must stay well below the 120s polling deadline in
 * index.ts, which is only evaluated between iterations -- without this, one
 * hung response wedges a poll loop past its budget indefinitely.
 */
export declare const REQUEST_TIMEOUT_MS = 30000;
export declare class ConfigurationError extends Error {
    constructor(message: string);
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
export declare function resolveApiUrl(rawUrl: string | undefined, options?: ResolveApiUrlOptions): string;
/**
 * fetch() with a hard per-request deadline.
 *
 * Node's fetch has no default timeout, so a server that accepts a connection
 * and never responds leaves the request pending forever.
 */
export declare function fetchWithTimeout(url: string, options?: RequestInit, timeoutMs?: number): Promise<Response>;
