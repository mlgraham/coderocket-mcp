#!/usr/bin/env node
/**
 * CodeRocket Deploy MCP Server
 *
 * Provides 9 tools for AI-powered deployment automation:
 * list_repos, deploy_repo, create_pr, generation_feedback,
 * list_reviews, get_review, account_status, repo_details, health_check
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, } from "@modelcontextprotocol/sdk/types.js";
import { resolveApiUrl, fetchWithTimeout } from "./config.js";
// Configuration
//
// CODEROCKET_API_URL is validated rather than trusted: every request carries
// `Authorization: Bearer crk_...`, so an unchecked value would let anything that
// can set an env var in this process redirect the user's API key elsewhere.
// Fail closed on a bad value -- starting up and leaking is worse than not
// starting. See config.ts (security audit finding F1).
let API_URL;
try {
    API_URL = resolveApiUrl(process.env.CODEROCKET_API_URL, {
        allowCustomHost: process.env.CODEROCKET_ALLOW_CUSTOM_API_URL === "1",
    });
}
catch (error) {
    console.error(`[coderocket-mcp] ${error.message}`);
    process.exit(1);
}
const API_KEY = process.env.CODEROCKET_API_KEY || "";
// Polling configuration
const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 120000;
async function apiRequest(method, path, body) {
    if (!API_KEY) {
        throw new ConfigError("CODEROCKET_API_KEY not set. Create a key at https://deploy.coderocket.com/settings, then add `export CODEROCKET_API_KEY=crk_...` to your shell profile and restart Claude Code.");
    }
    const url = `${API_URL}${path}`;
    const headers = {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
    };
    try {
        const response = await fetchWithTimeout(url, {
            method,
            headers,
            body: body ? JSON.stringify(body) : undefined,
        });
        let data;
        const text = await response.text();
        try {
            data = JSON.parse(text);
        }
        catch {
            data = { raw: text };
        }
        if (!response.ok) {
            if (response.status === 401) {
                throw new ApiError("API key is invalid or expired. Generate a new key at https://deploy.coderocket.com/settings", 401);
            }
            if (response.status === 429) {
                throw new ApiError("Rate limit reached. Please wait before trying again.", 429);
            }
            throw new ApiError(data?.detail || data?.message || `HTTP ${response.status}`, response.status);
        }
        return { ok: true, status: response.status, data };
    }
    catch (error) {
        if (error instanceof ApiError || error instanceof ConfigError) {
            throw error;
        }
        throw new ApiError(`Cannot connect to CodeRocket API at ${API_URL}: ${error.message}`, 0);
    }
}
class ApiError extends Error {
    status;
    constructor(message, status) {
        super(message);
        this.name = "ApiError";
        this.status = status;
    }
}
class ConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = "ConfigError";
    }
}
// ---------------------------------------------------------------------------
// Polling helper
// ---------------------------------------------------------------------------
async function pollUntilComplete(path, statusField, doneStatuses, failedStatuses) {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const { data } = await apiRequest("GET", path);
        const currentStatus = data[statusField];
        if (doneStatuses.includes(currentStatus)) {
            return data;
        }
        if (failedStatuses.includes(currentStatus)) {
            throw new ApiError(data.error_message || `Operation failed with status: ${currentStatus}`, 422);
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
    throw new ApiError("Operation timed out after 120 seconds.", 408);
}
// ---------------------------------------------------------------------------
// MCP response helpers
// ---------------------------------------------------------------------------
function textResult(text) {
    return {
        content: [{ type: "text", text }],
    };
}
function errorResult(message) {
    return {
        content: [{ type: "text", text: message }],
        isError: true,
    };
}
// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------
const tools = [
    {
        name: "list_repos",
        description: "List connected repositories with their analysis status, language, and framework.",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "deploy_repo",
        description: "Analyze a repository and generate a CI/CD workflow. Handles the full async flow internally (analyze → poll → generate → poll) and returns the complete YAML + explanation.",
        inputSchema: {
            type: "object",
            properties: {
                repo_id: {
                    type: "number",
                    description: "Repository ID from list_repos",
                },
                deploy_target: {
                    type: "string",
                    description: "Optional deploy target (e.g., 'aws-ecs', 'vercel', 'fly-io')",
                },
            },
            required: ["repo_id"],
        },
    },
    {
        name: "create_pr",
        description: "Create a GitHub pull request with the generated CI/CD workflow.",
        inputSchema: {
            type: "object",
            properties: {
                generation_id: {
                    type: "number",
                    description: "Generation ID from deploy_repo",
                },
            },
            required: ["generation_id"],
        },
    },
    {
        name: "generation_feedback",
        description: "Submit feedback on a generated workflow (worked, partial, or failed).",
        inputSchema: {
            type: "object",
            properties: {
                generation_id: {
                    type: "number",
                    description: "Generation ID",
                },
                feedback: {
                    type: "string",
                    enum: ["worked", "partial", "failed"],
                    description: "How well the generated workflow worked",
                },
                comment: {
                    type: "string",
                    description: "Optional feedback comment",
                },
            },
            required: ["generation_id", "feedback"],
        },
    },
    {
        name: "list_reviews",
        description: "List AI code reviews, optionally filtered by repository.",
        inputSchema: {
            type: "object",
            properties: {
                repository_id: {
                    type: "number",
                    description: "Optional repository ID to filter reviews",
                },
            },
        },
    },
    {
        name: "get_review",
        description: "Get detailed code review with all inline comments organized by severity.",
        inputSchema: {
            type: "object",
            properties: {
                review_id: {
                    type: "number",
                    description: "Review ID from list_reviews",
                },
            },
            required: ["review_id"],
        },
    },
    {
        name: "account_status",
        description: "Get account information including subscription tier, usage, and limits.",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "repo_details",
        description: "Get comprehensive repository details: analysis results, readiness score, optimizations, and generation history.",
        inputSchema: {
            type: "object",
            properties: {
                repo_id: {
                    type: "number",
                    description: "Repository ID",
                },
            },
            required: ["repo_id"],
        },
    },
    {
        name: "health_check",
        description: "Check connectivity to the CodeRocket API. Useful for debugging setup issues.",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
];
// ---------------------------------------------------------------------------
// Tool handlers
// ---------------------------------------------------------------------------
async function handleListRepos() {
    const { data } = await apiRequest("GET", "/repos/");
    const repos = data.results || data;
    if (!repos || repos.length === 0) {
        return "No repositories connected.\n\nTo get started:\n1. Install the CodeRocket Deploy GitHub App\n2. Select the repositories you want to connect";
    }
    const lines = repos.map((repo) => {
        const status = repo.analysis_status === "complete"
            ? `${repo.primary_language || "?"} / ${repo.detected_framework || "unknown"}`
            : repo.analysis_status;
        return `- **${repo.full_name}** (ID: ${repo.id}) — ${status}`;
    });
    return `Connected repositories:\n\n${lines.join("\n")}`;
}
async function handleDeployRepo(repoId, deployTarget) {
    // Step 1: Check current analysis status
    let repoData;
    try {
        const { data } = await apiRequest("GET", `/repos/${repoId}/`);
        repoData = data;
    }
    catch {
        throw new ApiError(`Repository ${repoId} not found.`, 404);
    }
    // Step 2: Analyze if needed
    if (repoData.analysis_status !== "complete") {
        await apiRequest("POST", `/repos/${repoId}/analyze/`);
        repoData = await pollUntilComplete(`/repos/${repoId}/`, "analysis_status", ["complete"], ["failed"]);
    }
    // Step 3: Generate workflow
    const generateBody = {};
    if (deployTarget) {
        generateBody.deploy_target = deployTarget;
    }
    const { data: genResponse } = await apiRequest("POST", `/repos/${repoId}/generate/`, generateBody);
    const generationId = genResponse.generation_id;
    // Step 4: Poll generation until complete
    const generation = await pollUntilComplete(`/generations/${generationId}/`, "status", ["completed"], ["failed"]);
    // Step 5: Format result
    const parts = [];
    parts.push(`## Workflow Generated for ${repoData.full_name}`);
    parts.push("");
    parts.push(`**Language:** ${repoData.primary_language || "detected"}`);
    parts.push(`**Framework:** ${repoData.detected_framework || "detected"}`);
    parts.push(`**Deploy Target:** ${generation.deploy_target || "auto-detected"}`);
    parts.push(`**Generation ID:** ${generationId}`);
    parts.push("");
    parts.push("### Generated Workflow");
    parts.push("");
    parts.push("```yaml");
    parts.push(generation.workflow_yaml);
    parts.push("```");
    parts.push("");
    parts.push("### Explanation");
    parts.push("");
    parts.push(generation.workflow_explanation);
    parts.push("");
    parts.push(`To create a PR with this workflow, use \`create_pr\` with generation_id: ${generationId}`);
    return parts.join("\n");
}
async function handleCreatePR(generationId) {
    const { data } = await apiRequest("POST", `/generations/${generationId}/create-pr/`);
    if (data.already_exists) {
        return `PR already exists: ${data.pr_url}`;
    }
    return `PR created successfully!\n\n- **PR #${data.pr_number}**: ${data.pr_url}\n- **Branch:** ${data.branch_name}\n\nReview and merge the PR to activate your CI/CD workflow.`;
}
async function handleGenerationFeedback(generationId, feedback, comment) {
    const body = { feedback };
    if (comment) {
        body.comment = comment;
    }
    await apiRequest("POST", `/generations/${generationId}/feedback/`, body);
    return `Feedback recorded: ${feedback}. Thank you!`;
}
async function handleListReviews(repositoryId) {
    const query = repositoryId ? `?repository=${repositoryId}` : "";
    const { data } = await apiRequest("GET", `/reviews/${query}`);
    const reviews = data.results || data;
    if (!reviews || reviews.length === 0) {
        return "No code reviews found.\n\nReviews are created automatically when PRs are opened on connected repositories with auto-review enabled.";
    }
    const lines = reviews.map((review) => {
        const statusIcon = review.status === "completed"
            ? review.approval_recommendation === "approve"
                ? "[APPROVED]"
                : review.approval_recommendation === "request_changes"
                    ? "[CHANGES REQUESTED]"
                    : "[REVIEWED]"
            : `[${review.status.toUpperCase()}]`;
        return `- ${statusIcon} **${review.pr_title}** (#${review.pr_number}) on ${review.repository_name || "repo"} — ${review.comments_count} comments`;
    });
    return `Code Reviews:\n\n${lines.join("\n")}`;
}
async function handleGetReview(reviewId) {
    const { data } = await apiRequest("GET", `/reviews/${reviewId}/`);
    const parts = [];
    parts.push(`## Code Review: ${data.pr_title} (#${data.pr_number})`);
    parts.push("");
    parts.push(`**Recommendation:** ${data.approval_recommendation || "pending"}`);
    parts.push(`**Files reviewed:** ${data.files_reviewed}`);
    parts.push(`**Comments:** ${data.comments_count}`);
    parts.push("");
    if (data.summary) {
        parts.push("### Summary");
        parts.push(data.summary);
        parts.push("");
    }
    if (data.comments && data.comments.length > 0) {
        const bySeverity = {
            critical: [],
            warning: [],
            suggestion: [],
            praise: [],
        };
        for (const comment of data.comments) {
            const severity = comment.severity || "suggestion";
            if (bySeverity[severity]) {
                bySeverity[severity].push(comment);
            }
        }
        for (const [severity, comments] of Object.entries(bySeverity)) {
            if (comments.length === 0)
                continue;
            parts.push(`### ${severity.charAt(0).toUpperCase() + severity.slice(1)} (${comments.length})`);
            parts.push("");
            for (const comment of comments) {
                const location = comment.line_number
                    ? `${comment.file_path}:${comment.line_number}`
                    : comment.file_path;
                parts.push(`**${location}**`);
                parts.push(comment.body);
                parts.push("");
            }
        }
    }
    return parts.join("\n");
}
async function handleAccountStatus() {
    const { data } = await apiRequest("GET", "/users/me/");
    const profile = data.profile || {};
    const limits = profile.limits || {};
    const parts = [];
    parts.push("## CodeRocket Account Status");
    parts.push("");
    parts.push(`**User:** ${data.username}`);
    parts.push(`**Tier:** ${profile.tier || "free"}`);
    parts.push("");
    parts.push("### Usage This Month");
    const genLimit = limits.generations_per_month === -1
        ? "Unlimited"
        : limits.generations_per_month;
    parts.push(`- **Generations:** ${profile.generations_this_month || 0} / ${genLimit}`);
    parts.push(`- **Repos connected:** ${profile.repos_connected || 0}`);
    parts.push(`- **Can generate:** ${limits.can_generate !== false ? "Yes" : "No (limit reached)"}`);
    return parts.join("\n");
}
async function handleRepoDetails(repoId) {
    // Fetch all data in parallel
    const [repoResult, analysisResult, readinessResult, optimizationsResult, generationsResult] = await Promise.allSettled([
        apiRequest("GET", `/repos/${repoId}/`),
        apiRequest("GET", `/repos/${repoId}/analysis/`),
        apiRequest("GET", `/repos/${repoId}/readiness/`),
        apiRequest("GET", `/repos/${repoId}/optimizations/`),
        apiRequest("GET", `/repos/${repoId}/generations/`),
    ]);
    const parts = [];
    // Repository info
    if (repoResult.status === "fulfilled") {
        const repo = repoResult.value.data;
        parts.push(`## ${repo.full_name}`);
        parts.push("");
        parts.push(`**Language:** ${repo.primary_language || "unknown"}`);
        parts.push(`**Framework:** ${repo.detected_framework || "unknown"}`);
        parts.push(`**Deploy Target:** ${repo.detected_deploy_target || "none detected"}`);
        parts.push(`**Analysis Status:** ${repo.analysis_status}`);
        parts.push(`**Default Branch:** ${repo.default_branch}`);
        parts.push("");
    }
    // Analysis results
    if (analysisResult.status === "fulfilled") {
        const analysis = analysisResult.value.data;
        if (analysis.analysis_data && Object.keys(analysis.analysis_data).length > 0) {
            parts.push("### Analysis Details");
            parts.push(JSON.stringify(analysis.analysis_data, null, 2));
            parts.push("");
        }
    }
    // Readiness
    if (readinessResult.status === "fulfilled") {
        parts.push("### Deploy Readiness");
        parts.push(JSON.stringify(readinessResult.value.data, null, 2));
        parts.push("");
    }
    // Optimizations
    if (optimizationsResult.status === "fulfilled") {
        const optimizations = optimizationsResult.value.data;
        if (optimizations && (Array.isArray(optimizations) ? optimizations.length > 0 : true)) {
            parts.push("### Suggested Optimizations");
            parts.push(JSON.stringify(optimizations, null, 2));
            parts.push("");
        }
    }
    // Generations
    if (generationsResult.status === "fulfilled") {
        const generations = generationsResult.value.data.results || generationsResult.value.data;
        if (generations && generations.length > 0) {
            parts.push("### Recent Generations");
            for (const gen of generations.slice(0, 5)) {
                parts.push(`- ID ${gen.id}: ${gen.status} (${gen.deploy_target || "auto"}) — ${gen.created_at}`);
            }
            parts.push("");
        }
    }
    return parts.join("\n") || "Repository not found.";
}
async function handleHealthCheck() {
    if (!API_KEY) {
        return "CODEROCKET_API_KEY not set.\n\nSetup instructions:\n1. Sign up at https://deploy.coderocket.com\n2. Install the GitHub App on your repositories\n3. Go to Settings > API Keys and create a key\n4. Add to your shell profile (~/.zshrc or ~/.bashrc): export CODEROCKET_API_KEY=crk_your_key_here\n5. Restart Claude Code (the MCP server reads the key from your shell environment on startup)";
    }
    const { data } = await apiRequest("GET", "/health/");
    return `CodeRocket API: Connected\nStatus: ${data.status || "healthy"}\nAPI URL: ${API_URL}`;
}
// ---------------------------------------------------------------------------
// MCP Server
// ---------------------------------------------------------------------------
const server = new Server({
    name: "coderocket-deploy",
    version: "1.0.0",
}, {
    capabilities: {
        tools: {},
    },
});
server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools,
}));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
        switch (name) {
            case "list_repos":
                return textResult(await handleListRepos());
            case "deploy_repo": {
                const { repo_id, deploy_target } = args;
                return textResult(await handleDeployRepo(repo_id, deploy_target));
            }
            case "create_pr": {
                const { generation_id } = args;
                return textResult(await handleCreatePR(generation_id));
            }
            case "generation_feedback": {
                const { generation_id, feedback, comment } = args;
                return textResult(await handleGenerationFeedback(generation_id, feedback, comment));
            }
            case "list_reviews": {
                const { repository_id } = (args || {});
                return textResult(await handleListReviews(repository_id));
            }
            case "get_review": {
                const { review_id } = args;
                return textResult(await handleGetReview(review_id));
            }
            case "account_status":
                return textResult(await handleAccountStatus());
            case "repo_details": {
                const { repo_id } = args;
                return textResult(await handleRepoDetails(repo_id));
            }
            case "health_check":
                return textResult(await handleHealthCheck());
            default:
                throw new Error(`Unknown tool: ${name}`);
        }
    }
    catch (error) {
        return errorResult(error.message || String(error));
    }
});
// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
async function runServer() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("CodeRocket Deploy MCP Server running on stdio");
}
runServer().catch((error) => {
    console.error("Server error:", error);
    process.exit(1);
});
