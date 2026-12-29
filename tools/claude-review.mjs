#!/usr/bin/env node
// Automated local Claude Code review runner for PawPawCare.
//
// Detects changed files (branch diff vs main, pre-push ref ranges, staged, or
// uncommitted), runs fast deterministic pre-checks, embeds the diff on stdin,
// dispatches the matching strictly read-only `.claude/agents/*-reviewer.md`
// agents in parallel (`--tools Read,Grep,Glob`, no Bash/Edit/Write), saves a
// consolidated report to `.reviews/latest.md`, and fails closed (exits 1) on
// any 🔴 Critical finding, malformed/missing report, or runner error.
//
// Usage:
//   .\review                         # auto-detect branch or uncommitted diff
//   .\review --dry-run               # show routing & commands without calling Claude
//   .\review --staged                # review staged changes only
//   .\review --uncommitted           # review working tree + untracked changes
//   .\review --base main             # explicit base ref for git diff <base>...HEAD
//   .\review --agents mobile-reviewer,security-reviewer
//   .\review --all                   # run all 3 reviewers regardless of diff paths
//   .\review --model opus --effort high --max-budget-usd 2
//   .\review --no-checks             # skip local pre-checks
//   .\review --ultra                 # run `claude ultrareview` (cloud multi-agent)
//   .\review --install-hook          # install smart git pre-push hook
//   .\review --uninstall-hook        # remove managed git pre-push hook

import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REVIEWS_DIR = join(REPO_ROOT, ".reviews");
export const LATEST_REPORT = join(REVIEWS_DIR, "latest.md");
export const LAST_PASSED_FILE = join(REVIEWS_DIR, ".last-passed.json");
export const HOOK_PATH = join(REPO_ROOT, ".git", "hooks", "pre-push");
export const HOOK_MARKER = "# pawpawcare-managed-claude-review-hook";

export const ALL_AGENTS = ["security-reviewer", "mobile-reviewer", "web-ci-reviewer"];

const ZERO_SHA = "0000000000000000000000000000000000000000";
const MAX_INLINE_DIFF_CHARS = 120_000;
const MAX_UNTRACKED_FILE_CHARS = 24_000;

const FINGERPRINT_SENSITIVE_FILES = new Set([
  "frontend/app.json",
  "frontend/app.config.js",
  "frontend/eas.json",
  "frontend/package.json",
  "frontend/fingerprint.config.js",
]);

// Strictly read-only file inspection tools only — Bash, Edit, Write,
// NotebookEdit, and web tools are completely removed from the session so
// untrusted text inside a reviewed diff can never execute commands or write files.
export const READ_ONLY_TOOLS = "Read,Grep,Glob";
export const DISALLOWED_TOOLS = "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch";

// ── CLI arg parsing ──────────────────────────────────────────────────────────

export function parseArgs(argv) {
  const opts = {
    mode: "auto", // auto | branch | staged | uncommitted
    base: "main",
    agents: null,
    all: false,
    dryRun: false,
    noChecks: false,
    ultra: false,
    model: null,
    effort: "high",
    maxBudgetUsd: null,
    installHook: false,
    uninstallHook: false,
    fromHook: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--staged") opts.mode = "staged";
    else if (arg === "--uncommitted") opts.mode = "uncommitted";
    else if (arg === "--base") {
      opts.base = argv[++i] || "main";
      opts.mode = "branch";
    } else if (arg === "--agents") {
      const val = argv[++i] || "";
      opts.agents = val
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--all") opts.all = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--no-checks") opts.noChecks = true;
    else if (arg === "--ultra") opts.ultra = true;
    else if (arg === "--model") opts.model = argv[++i] || null;
    else if (arg === "--effort") opts.effort = argv[++i] || "high";
    else if (arg === "--max-budget-usd") opts.maxBudgetUsd = argv[++i] || null;
    else if (arg === "--install-hook") opts.installHook = true;
    else if (arg === "--uninstall-hook") opts.uninstallHook = true;
    else if (arg === "--from-hook") opts.fromHook = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

// ── Path routing ─────────────────────────────────────────────────────────────

export function normalizePath(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Map changed repo-relative paths to the matching `.claude/agents/` reviewers.
 * Returns agents in stable order: security-reviewer, mobile-reviewer, web-ci-reviewer.
 */
export function selectReviewers(files) {
  const picked = new Set();
  for (const raw of files) {
    const f = normalizePath(raw);
    if (!f) continue;

    if (f.startsWith("backend/resources/views/")) {
      picked.add("web-ci-reviewer");
      continue;
    }

    if (
      f.startsWith("backend/app/") ||
      f.startsWith("backend/routes/") ||
      f.startsWith("backend/config/") ||
      f.startsWith("backend/database/") ||
      f.startsWith("backend/bootstrap/") ||
      f.startsWith("backend/lang/") ||
      f === "backend/composer.json" ||
      f === "backend/composer.lock" ||
      f === "backend/Dockerfile" ||
      f === "backend/phpunit.xml"
    ) {
      picked.add("security-reviewer");
    }

    if (f.startsWith("frontend/")) {
      picked.add("mobile-reviewer");
    }

    if (
      f.startsWith("website/") ||
      f.startsWith("tests/website/") ||
      f.startsWith("tests/tools/") ||
      f.startsWith(".github/") ||
      f.startsWith(".claude/agents/") ||
      f.startsWith("tools/") ||
      f.startsWith("loadtest/") ||
      f === ".easignore" ||
      f === "review.cmd" ||
      f === "wrangler.toml"
    ) {
      picked.add("web-ci-reviewer");
    }
  }
  return ALL_AGENTS.filter((a) => picked.has(a));
}

export function detectFingerprintSensitive(files) {
  return files
    .map(normalizePath)
    .filter((f) => FINGERPRINT_SENSITIVE_FILES.has(f) || f.startsWith("frontend/modules/"));
}

/** Filter changed files relevant to a single reviewer so prompts stay focused. */
export function filesForAgent(agent, files) {
  const norm = files.map(normalizePath);
  if (agent === "security-reviewer") {
    return norm.filter((f) => f.startsWith("backend/") && !f.startsWith("backend/resources/views/"));
  }
  if (agent === "mobile-reviewer") {
    return norm.filter((f) => f.startsWith("frontend/"));
  }
  if (agent === "web-ci-reviewer") {
    return norm.filter(
      (f) =>
        f.startsWith("website/") ||
        f.startsWith("tests/") ||
        f.startsWith("backend/resources/views/") ||
        f.startsWith(".github/") ||
        f.startsWith(".claude/agents/") ||
        f.startsWith("tools/") ||
        f.startsWith("loadtest/") ||
        f === ".easignore" ||
        f === "review.cmd" ||
        f === "wrangler.toml",
    );
  }
  return norm;
}

// ── Windows-safe Claude binary resolution ────────────────────────────────────

/**
 * Extract native `.exe` path from an npm-generated `claude.cmd` shim so Node
 * can spawn Claude directly with `shell: false` (no cmd.exe quoting bugs and
 * no PowerShell ExecutionPolicy failures).
 */
export function parseCmdShimTarget(shimContent, shimPath) {
  const match = shimContent.match(/"%dp0%[\\/]([^"\r\n]+\.exe)"/i);
  if (!match) return null;
  const rel = match[1].replace(/\\/g, "/");
  return resolve(dirname(shimPath), rel);
}

export function resolveClaudeBinary(platform = process.platform, env = process.env) {
  if (env.CLAUDE_BIN) return env.CLAUDE_BIN;
  if (platform !== "win32") return "claude";

  try {
    const out = execFileSync("where.exe", ["claude.exe"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const first = out.trim().split(/\r?\n/)[0];
    if (first && existsSync(first)) return first;
  } catch {
    // Fall through to claude.cmd resolution
  }

  try {
    const out = execFileSync("where.exe", ["claude.cmd"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const shimPath = out.trim().split(/\r?\n/)[0];
    if (shimPath && existsSync(shimPath)) {
      const target = parseCmdShimTarget(readFileSync(shimPath, "utf8"), shimPath);
      if (target && existsSync(target)) return target;
      return shimPath;
    }
  } catch {
    // Not found
  }

  return "claude";
}

// ── Claude CLI argument & prompt builders ────────────────────────────────────

export function buildClaudeArgs(agent, opts = {}) {
  const args = [
    "-p",
    "--agent",
    agent,
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--tools",
    READ_ONLY_TOOLS,
    "--allowed-tools",
    READ_ONLY_TOOLS,
    "--disallowed-tools",
    DISALLOWED_TOOLS,
    "--no-session-persistence",
    "--no-chrome",
  ];

  if (opts.model) args.push("--model", opts.model);
  if (opts.effort) args.push("--effort", opts.effort);
  if (opts.maxBudgetUsd) args.push("--max-budget-usd", String(opts.maxBudgetUsd));

  return args;
}

export function buildReviewPrompt({ agent, scopeLabel, files, diffText }) {
  const scoped = filesForAgent(agent, files);
  const targetFiles = scoped.length ? scoped : files;
  const list = targetFiles.map((f) => `- ${f}`).join("\n");

  const trimmedDiff =
    diffText && diffText.length > MAX_INLINE_DIFF_CHARS
      ? `${diffText.slice(0, MAX_INLINE_DIFF_CHARS)}\n\n... [diff truncated at ${MAX_INLINE_DIFF_CHARS} chars; use Read on any file above for full context] ...`
      : diffText || "(no diff text — inspect the listed files directly with Read)";

  return [
    `Review the ${scopeLabel} using your ${agent} checklist.`,
    "You have strictly read-only file tools (Read, Grep, Glob) and no shell. The exact diff is attached below; use Read on any surrounding file when safety depends on full-file context.",
    "",
    "Changed files in scope:",
    list,
    "",
    "```diff",
    trimmedDiff,
    "```",
    "",
    "IMPORTANT: Follow your exact Output format (including `### 🔴 Critical`, `### 🟠 Warning`, `### 🟡 Note`, and a `**Verdict:**` line). Use `None.` for empty sections. Cite exact `file:line` references.",
  ].join("\n");
}

// ── Verdict & severity parsing (fail-closed) ─────────────────────────────────

/**
 * Parse a reviewer's markdown report into severity counts, verdict line, and
 * structural validity. Counts top-level bullets only (indented sub-bullets do
 * not inflate counts), and marks reports missing either `### 🔴 Critical` or
 * `**Verdict:**` as invalid so the gate fails closed.
 */
export function parseReviewOutput(markdown) {
  const text = String(markdown || "");
  const sections = { critical: 0, warning: 0, note: 0 };
  let current = null;
  let hasCriticalHeading = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (/^#{2,4}\s+.*(🔴|Critical\b)/i.test(trimmed)) {
      current = "critical";
      hasCriticalHeading = true;
      continue;
    }
    if (/^#{2,4}\s+.*(🟠|Warning\b)/i.test(trimmed)) {
      current = "warning";
      continue;
    }
    if (/^#{2,4}\s+.*(🟡|Note\b)/i.test(trimmed)) {
      current = "note";
      continue;
    }
    if (/^#{1,4}\s+/.test(trimmed) || /^\*\*Verdict:\*\*/i.test(trimmed)) {
      current = null;
      continue;
    }
    if (current === "critical") {
      // Fail closed in Critical: count standard list items (bullets or numbered),
      // AND treat any unrecognized non-blank, non-placeholder top-level line as
      // a Critical finding so unusual formatting can never pass silently.
      const isIndentedContinuation = /^\s{2,}/.test(rawLine);
      if (!trimmed || isIndentedContinuation) continue;
      const body = trimmed.replace(/^(?:[-*+]|\d+[.)])\s+/, "").trim();
      if (!/^(none\.?|no\s+findings\.?|n\/a\.?|—|-)$/i.test(body)) {
        sections.critical++;
      }
      continue;
    }
    // Count only top-level bullets or numbered items (0–1 leading spaces), not nested sub-bullets
    if (current && /^\s?(?:[-*+]|\d+[.)])\s+/.test(rawLine)) {
      const body = trimmed.replace(/^(?:[-*+]|\d+[.)])\s+/, "").trim();
      if (!/^(none\.?|no\s+findings\.?|n\/a\.?|—|-)$/i.test(body)) {
        sections[current]++;
      }
    }
  }

  const verdictMatch = text.match(/^\*\*Verdict:\*\*\s*(.+)$/im);
  const hasVerdict = Boolean(verdictMatch && verdictMatch[1].trim());
  const verdict = hasVerdict ? verdictMatch[1].trim() : "No verdict line found";
  const valid = hasCriticalHeading && hasVerdict;

  return {
    ...sections,
    verdict,
    valid,
    hasCritical: sections.critical > 0,
  };
}

// ── Git pre-push stdin parsing ───────────────────────────────────────────────

export function parsePrePushUpdates(stdinText) {
  const updates = [];
  for (const raw of String(stdinText || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [localRef, localSha, remoteRef, remoteSha] = line.split(/\s+/);
    if (!localRef || !localSha) continue;
    const isDelete = localSha === ZERO_SHA || localRef === "(delete)";
    const isTag =
      localRef.startsWith("refs/tags/") || String(remoteRef || "").startsWith("refs/tags/");
    updates.push({
      localRef,
      localSha,
      remoteRef: remoteRef || "",
      remoteSha: remoteSha || ZERO_SHA,
      isDelete,
      isTag,
    });
  }
  return updates;
}

/**
 * True when a git pre-push stdin payload contains only tag pushes or remote
 * branch deletions (neither needs a code review).
 */
export function shouldSkipHookPush(stdinText) {
  const updates = parsePrePushUpdates(stdinText);
  if (updates.length === 0) return false;
  return updates.every((u) => u.isDelete || u.isTag);
}

// ── Git helpers & diff collection ────────────────────────────────────────────

function git(args, allowFail = false) {
  try {
    return execFileSync("git", args, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (allowFail) return "";
    throw err;
  }
}

function gitTrim(args, allowFail = false) {
  return git(args, allowFail).trim();
}

function formatUntrackedDiffs(untrackedFiles) {
  const chunks = [];
  for (const rel of untrackedFiles) {
    const abs = join(REPO_ROOT, rel);
    if (!existsSync(abs)) continue;
    try {
      const stat = statSync(abs);
      if (!stat.isFile()) continue;
      if (stat.size > 256_000) {
        chunks.push(`diff --git a/${rel} b/${rel}\nnew file (${stat.size} bytes — skipped inline; use Read if needed)`);
        continue;
      }
      const raw = readFileSync(abs, "utf8");
      if (raw.includes("\0")) {
        chunks.push(`diff --git a/${rel} b/${rel}\nBinary file (untracked)`);
        continue;
      }
      const clipped =
        raw.length > MAX_UNTRACKED_FILE_CHARS
          ? `${raw.slice(0, MAX_UNTRACKED_FILE_CHARS)}\n... [truncated]`
          : raw;
      const body = clipped
        .split(/\r?\n/)
        .map((l) => `+${l}`)
        .join("\n");
      chunks.push(`diff --git a/${rel} b/${rel}\nnew file (untracked)\n--- /dev/null\n+++ b/${rel}\n${body}`);
    } catch {
      // Ignore unreadable untracked file
    }
  }
  return chunks.join("\n\n");
}

function collectDiffForFiles(scope, agentFiles) {
  const pathspec = agentFiles.length ? ["--", ...agentFiles] : [];
  if (scope.kind === "staged") {
    return git(["diff", "--cached", ...pathspec], true);
  }
  if (scope.kind === "uncommitted") {
    const trackedDiff = git(["diff", "HEAD", ...pathspec], true);
    const untrackedInScope = (scope.untracked || []).filter(
      (f) => agentFiles.length === 0 || agentFiles.includes(normalizePath(f)),
    );
    const untrackedDiff = formatUntrackedDiffs(untrackedInScope);
    return [trackedDiff, untrackedDiff].filter(Boolean).join("\n\n");
  }
  if (scope.kind === "hook-ranges") {
    return scope.ranges
      .map((r) => {
        const header = `# Push range ${r.label} (${r.rangeSpec})`;
        const body = git(["diff", r.rangeSpec, ...pathspec], true);
        return body ? `${header}\n${body}` : "";
      })
      .filter(Boolean)
      .join("\n\n");
  }
  // branch mode
  const parts = [git(["diff", `${scope.base}...HEAD`, ...pathspec], true)];
  if (scope.includeUncommitted) {
    parts.push(git(["diff", "HEAD", ...pathspec], true));
    const untrackedInScope = (scope.untracked || []).filter(
      (f) => agentFiles.length === 0 || agentFiles.includes(normalizePath(f)),
    );
    parts.push(formatUntrackedDiffs(untrackedInScope));
  }
  return parts.filter(Boolean).join("\n\n");
}

function commitExists(sha) {
  if (!sha || sha === ZERO_SHA) return false;
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function isAncestor(ancestorSha, descendantSha) {
  if (!ancestorSha || !descendantSha || ancestorSha === ZERO_SHA || descendantSha === ZERO_SHA) {
    return false;
  }
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestorSha, descendantSha], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

export function detectHookScope(stdinText, defaultBase = "main") {
  const updates = parsePrePushUpdates(stdinText).filter((u) => !u.isDelete && !u.isTag);
  const ranges = [];
  const allFiles = new Set();

  for (const u of updates) {
    const branchName = u.localRef.replace(/^refs\/heads\//, "");
    let baseSha = u.remoteSha;
    let rangeSpec;

    if (baseSha === ZERO_SHA || !commitExists(baseSha)) {
      // Brand-new remote branch or missing remote object (e.g. force-push/stale clone):
      // fall back to merge-base with main, failing loudly if localSha itself is invalid.
      const mb = gitTrim(["merge-base", defaultBase, u.localSha], true);
      if (mb && mb !== u.localSha) {
        baseSha = mb;
        rangeSpec = `${mb}..${u.localSha}`;
      } else {
        const parent = gitTrim(["rev-parse", `${u.localSha}^`], true);
        if (parent) {
          baseSha = parent;
          rangeSpec = `${parent}..${u.localSha}`;
        } else {
          // Root commit with no parent
          baseSha = ZERO_SHA;
          rangeSpec = u.localSha;
        }
      }
    } else {
      rangeSpec = `${baseSha}..${u.localSha}`;
    }

    // Never swallow git diff errors in hook mode (fail closed instead of empty diff)
    const diffOut =
      baseSha === ZERO_SHA
        ? gitTrim(["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", u.localSha], false)
        : gitTrim(["diff", "--name-only", rangeSpec], false);
    const files = diffOut.split(/\r?\n/).filter(Boolean);
    for (const f of files) allFiles.add(f);
    ranges.push({
      label: branchName,
      localSha: u.localSha,
      baseSha,
      rangeSpec,
    });
  }

  const primary = ranges[0];
  return {
    kind: "hook-ranges",
    branch: primary ? primary.label : gitTrim(["branch", "--show-current"], true) || "detached",
    head: primary ? primary.localSha : gitTrim(["rev-parse", "HEAD"], true),
    base: primary ? primary.baseSha : defaultBase,
    baseSha: primary ? primary.baseSha : "",
    mergeBaseSha: primary ? gitTrim(["merge-base", defaultBase, primary.localSha], true) : "",
    scopeLabel:
      ranges.length === 1
        ? `push ${ranges[0].label} (${ranges[0].baseSha.slice(0, 8)}..${ranges[0].localSha.slice(0, 8)})`
        : `push (${ranges.length} refs)`,
    files: [...allFiles].sort(),
    untracked: [],
    ranges,
    cacheable: ranges.length === 1,
  };
}

export function detectScope(opts, hookStdin = "") {
  if (opts.fromHook) {
    const updates = parsePrePushUpdates(hookStdin);
    if (updates.length > 0) {
      return detectHookScope(hookStdin, opts.base || "main");
    }
  }

  const branch = gitTrim(["branch", "--show-current"], true) || "detached";
  const head = gitTrim(["rev-parse", "HEAD"], true);

  const listUncommitted = () => {
    const tracked = gitTrim(["diff", "--name-only", "HEAD"], true)
      .split(/\r?\n/)
      .filter(Boolean);
    const untracked = gitTrim(["ls-files", "--others", "--exclude-standard"], true)
      .split(/\r?\n/)
      .filter(Boolean);
    return {
      files: [...new Set([...tracked, ...untracked])].sort(),
      untracked,
    };
  };

  if (opts.mode === "staged") {
    const files = gitTrim(["diff", "--cached", "--name-only"], true)
      .split(/\r?\n/)
      .filter(Boolean);
    return {
      kind: "staged",
      branch,
      head,
      base: "HEAD",
      baseSha: head,
      scopeLabel: "staged changes",
      files,
      untracked: [],
      cacheable: false,
    };
  }

  if (opts.mode === "uncommitted") {
    const { files, untracked } = listUncommitted();
    return {
      kind: "uncommitted",
      branch,
      head,
      base: "HEAD",
      baseSha: head,
      scopeLabel: "uncommitted working-tree changes",
      files,
      untracked,
      cacheable: false,
    };
  }

  const baseRef = opts.base || "main";
  const baseSha = gitTrim(["rev-parse", baseRef], true);
  const branchFiles =
    branch !== baseRef || opts.mode === "branch"
      ? gitTrim(["diff", "--name-only", `${baseRef}...HEAD`], true)
          .split(/\r?\n/)
          .filter(Boolean)
      : [];

  if (branchFiles.length > 0 || opts.mode === "branch") {
    const unc = opts.fromHook ? { files: [], untracked: [] } : listUncommitted();
    const combined = [...new Set([...branchFiles, ...unc.files])].sort();
    const mergeBaseSha = gitTrim(["merge-base", baseRef, head], true);
    return {
      kind: "branch",
      branch,
      head,
      base: baseRef,
      baseSha,
      mergeBaseSha,
      scopeLabel:
        unc.files.length > 0
          ? `branch ${branch} vs ${baseRef} (+ uncommitted changes)`
          : `branch ${branch} vs ${baseRef}`,
      files: combined,
      untracked: unc.untracked,
      includeUncommitted: unc.files.length > 0,
      cacheable: unc.files.length === 0,
    };
  }

  if (opts.fromHook) {
    return {
      kind: "branch",
      branch,
      head,
      base: baseRef,
      baseSha,
      scopeLabel: `branch ${branch} vs ${baseRef}`,
      files: [],
      untracked: [],
      cacheable: true,
    };
  }

  const { files, untracked } = listUncommitted();
  return {
    kind: "uncommitted",
    branch,
    head,
    base: "HEAD",
    baseSha: head,
    scopeLabel: "uncommitted changes on main",
    files,
    untracked,
    cacheable: false,
  };
}

// ── Deterministic pre-checks ─────────────────────────────────────────────────

export function checkEasignoreSafety(easignorePath = join(REPO_ROOT, ".easignore")) {
  if (!existsSync(easignorePath)) return [];
  const lines = readFileSync(easignorePath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const exclusions = lines.filter((l) => !l.startsWith("!"));
  const negations = lines.filter((l) => l.startsWith("!"));
  const required = [
    { name: "*.jks", re: /\*\.jks/ },
    { name: "*.keystore", re: /\*\.keystore/ },
    { name: "*.p8", re: /\*\.p8/ },
    { name: "*.p12", re: /\*\.p12/ },
    { name: "google-service-account.json", re: /google-service-account\.json/ },
    { name: ".env*", re: /(^|\/)\.env(\*|\.\*|$)/ },
    { name: "node_modules/", re: /node_modules/ },
    { name: "frontend/dist/", re: /frontend\/dist\/?/ },
    { name: "design/", re: /^\/?design\/?$/ },
    { name: "backend/", re: /^\/?backend\/?$/ },
    { name: ".reviews/", re: /^\/?\.reviews\/?$/ },
  ];
  const warnings = [];
  for (const req of required) {
    if (!exclusions.some((l) => req.re.test(l))) {
      warnings.push(`.easignore does not exclude ${req.name} (EAS ignores .gitignore when .easignore exists)`);
    }
    const reincluded = negations.find((l) => req.re.test(l.slice(1)));
    if (reincluded) {
      warnings.push(`.easignore re-includes sensitive/excluded pattern via negation: ${reincluded}`);
    }
  }
  return warnings;
}

function runPreChecks(files, dryRun) {
  const warnings = [];
  const norm = files.map(normalizePath);

  const fpFiles = detectFingerprintSensitive(norm);
  if (fpFiles.length) {
    warnings.push(
      `EAS FINGERPRINT WARNING: changed ${fpFiles.join(", ")}. Verify \`npx expo-updates fingerprint:generate --platform android\` before merging to main.`,
    );
  }

  if (norm.includes(".easignore")) {
    warnings.push(...checkEasignoreSafety());
  }

  const runWebsiteTests = norm.some(
    (f) => f.startsWith("website/") || f.startsWith("tests/website/") || f === "tools/bump-asset-versions.mjs",
  );
  const runToolsTests = norm.some(
    (f) => f.startsWith("tools/") || f.startsWith("tests/tools/") || f.startsWith(".claude/agents/"),
  );

  const testCommands = [];
  if (runWebsiteTests) testCommands.push(["--test", "tests/website/*.test.mjs"]);
  if (runToolsTests) testCommands.push(["--test", "tests/tools/*.test.mjs"]);

  for (const args of testCommands) {
    if (dryRun) {
      console.log(`[dry-run] pre-check: node ${args.join(" ")}`);
      continue;
    }
    console.log(`Running pre-check: node ${args.join(" ")}`);
    try {
      execFileSync(process.execPath, args, { cwd: REPO_ROOT, stdio: "inherit" });
    } catch {
      return { ok: false, warnings };
    }
  }

  return { ok: true, warnings };
}

// ── Claude runner ────────────────────────────────────────────────────────────

function runSingleReviewer(claudeBin, agent, opts, scope) {
  const args = buildClaudeArgs(agent, opts);
  const scopedFiles = filesForAgent(agent, scope.files);
  const diffText = collectDiffForFiles(scope, scopedFiles.length ? scopedFiles : scope.files);
  const prompt = buildReviewPrompt({
    agent,
    scopeLabel: scope.scopeLabel,
    files: scope.files,
    diffText,
  });
  const started = Date.now();

  return new Promise((resolveRun) => {
    const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(claudeBin);
    const child = spawn(claudeBin, args, {
      cwd: REPO_ROOT,
      shell: useShell,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", (err) => {
      resolveRun({
        agent,
        ok: false,
        code: 1,
        durationMs: Date.now() - started,
        output: `Failed to launch Claude CLI (${claudeBin}): ${err.message}`,
        parsed: { critical: 0, warning: 0, note: 0, valid: false, hasCritical: false, verdict: "Runner error" },
      });
    });
    child.on("close", (code) => {
      const output = stdout.trim() || stderr.trim() || "(no output)";
      const parsed = parseReviewOutput(output);
      resolveRun({
        agent,
        ok: code === 0 && parsed.valid,
        code: code ?? 1,
        durationMs: Date.now() - started,
        output,
        stderr: stderr.trim(),
        parsed,
      });
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

function runUltraReview(claudeBin, scope, dryRun) {
  const args = ["ultrareview", scope.base || "main", "--no-post", "--trust-workspace"];
  if (dryRun) {
    console.log(`[dry-run] ${claudeBin} ${args.join(" ")}`);
    return Promise.resolve(0);
  }
  return new Promise((resolveCode) => {
    const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(claudeBin);
    const child = spawn(claudeBin, args, {
      cwd: REPO_ROOT,
      shell: useShell,
      stdio: "inherit",
    });
    child.on("close", (code) => resolveCode(code ?? 1));
    child.on("error", (err) => {
      console.error(`Failed to launch Claude ultrareview: ${err.message}`);
      resolveCode(1);
    });
  });
}

// ── Pass cache & git pre-push hook ───────────────────────────────────────────

function readLastPassed() {
  if (!existsSync(LAST_PASSED_FILE)) return null;
  try {
    return JSON.parse(readFileSync(LAST_PASSED_FILE, "utf8"));
  } catch {
    return null;
  }
}

function writeLastPassed(record) {
  mkdirSync(REVIEWS_DIR, { recursive: true });
  writeFileSync(LAST_PASSED_FILE, `${JSON.stringify(record, null, 2)}\n`, "utf8");
}

export function isCacheHit(cached, { head, baseSha, agents }, ancestorCheck = isAncestor) {
  if (!cached || !head || !baseSha) return false;
  if (cached.head !== head) return false;
  if (JSON.stringify(cached.agents) !== JSON.stringify(agents)) return false;
  if (cached.baseSha === baseSha) return true;
  // A manual `.\review` on branch vs main already verified [mergeBaseSha..head],
  // which is a superset of any incremental push [remoteSha..head] where
  // mergeBaseSha is an ancestor of remoteSha.
  if (cached.mergeBaseSha && ancestorCheck(cached.mergeBaseSha, baseSha)) {
    return true;
  }
  return false;
}

function installHook() {
  const hooksDir = dirname(HOOK_PATH);
  if (!existsSync(hooksDir)) {
    throw new Error(`Git hooks directory not found at ${hooksDir}`);
  }
  if (existsSync(HOOK_PATH)) {
    const existing = readFileSync(HOOK_PATH, "utf8");
    if (!existing.includes(HOOK_MARKER)) {
      throw new Error(
        `An unmanaged pre-push hook already exists at ${HOOK_PATH}. Remove or merge it manually first.`,
      );
    }
  }
  const script = [
    "#!/usr/bin/env sh",
    HOOK_MARKER,
    "# Automatic read-only Claude review before pushing code branches.",
    "# Bypass once with: git push --no-verify  (or SKIP_CLAUDE_REVIEW=1)",
    "",
    'if [ "${SKIP_CLAUDE_REVIEW:-0}" = "1" ]; then',
    '  echo "[claude-review] skipped (SKIP_CLAUDE_REVIEW=1)"',
    "  exit 0",
    "fi",
    "",
    "node tools/claude-review.mjs --from-hook",
    "",
  ].join("\n");
  writeFileSync(HOOK_PATH, script, "utf8");
  try {
    chmodSync(HOOK_PATH, 0o755);
  } catch {
    // chmod is a no-op on Windows
  }
  console.log(`Installed git pre-push hook at ${HOOK_PATH}`);
  console.log("Tip: if you run .\\review first and it passes, git push skips re-running for that commit.");
  console.log("Escape hatch: git push --no-verify  (or SKIP_CLAUDE_REVIEW=1)");
}

function uninstallHook() {
  if (!existsSync(HOOK_PATH)) {
    console.log("No pre-push hook installed.");
    return;
  }
  const existing = readFileSync(HOOK_PATH, "utf8");
  if (!existing.includes(HOOK_MARKER)) {
    throw new Error(`Refusing to delete unmanaged hook at ${HOOK_PATH}.`);
  }
  unlinkSync(HOOK_PATH);
  console.log(`Removed managed pre-push hook at ${HOOK_PATH}`);
}

// ── Report formatting ────────────────────────────────────────────────────────

export function formatConsolidatedReport({ scope, results, warnings, generatedAt }) {
  const rows = results.map((r) => {
    const status = !r.ok || !r.parsed.valid ? "ERROR" : r.parsed.hasCritical ? "BLOCK" : "PASS";
    const sec = (r.durationMs / 1000).toFixed(1);
    return `| \`${r.agent}\` | ${status} | ${r.parsed.critical} | ${r.parsed.warning} | ${r.parsed.note} | ${sec}s |`;
  });

  const parts = [
    `# Claude Code Review — ${scope.scopeLabel}`,
    "",
    `> **Generated:** ${generatedAt} · **Branch:** \`${scope.branch}\` · **HEAD:** \`${scope.head.slice(0, 8)}\` · **Files:** ${scope.files.length}`,
    "",
  ];

  if (warnings.length) {
    parts.push("## Pre-Check Warnings", "");
    for (const w of warnings) parts.push(`- ${w}`);
    parts.push("");
  }

  parts.push(
    "## Summary",
    "",
    "| Reviewer | Status | Critical | Warning | Note | Time |",
    "|---|---|---:|---:|---:|---:|",
    ...rows,
    "",
    "---",
    "",
  );

  for (const r of results) {
    parts.push(r.output, "", "---", "");
  }

  return `${parts.join("\n").trim()}\n`;
}

function printHelp() {
  console.log(`PawPawCare Automated Claude Terminal Reviewer

Usage:
  .\\review [options]
  node tools/claude-review.mjs [options]

Scope:
  (default)             Branch diff vs main (falls back to uncommitted on main)
  --staged              Review staged changes only
  --uncommitted         Review working tree + untracked files
  --base <ref>          Compare against explicit base ref (default: main)

Reviewers:
  (default)             Auto-select from changed paths
  --agents <list>       Comma-separated: security-reviewer,mobile-reviewer,web-ci-reviewer
  --all                 Run all 3 reviewers
  --ultra               Use Claude cloud multi-agent \`claude ultrareview\`

Execution:
  --dry-run             Print routing, pre-checks, and commands without invoking Claude
  --no-checks           Skip fast deterministic local pre-checks
  --model <alias>       Override Claude model (e.g. opus, sonnet)
  --effort <level>      Effort level: low | medium | high | xhigh | max (default: high)
  --max-budget-usd <n>  Optional dollar cap per reviewer (API key mode)

Automation:
  --install-hook        Install smart git pre-push hook (skips already-passed HEAD commits)
  --uninstall-hook      Remove managed git pre-push hook`);
}

function readHookStdin() {
  if (process.stdin.isTTY) return "";
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.installHook) {
    installHook();
    return;
  }
  if (opts.uninstallHook) {
    uninstallHook();
    return;
  }

  const hookStdin = opts.fromHook ? readHookStdin() : "";
  if (opts.fromHook && shouldSkipHookPush(hookStdin)) {
    console.log("[claude-review] tag push or branch deletion — skipping.");
    return;
  }

  const scope = detectScope(opts, hookStdin);

  if (scope.files.length === 0) {
    console.log(`No changed files found for ${scope.scopeLabel}. Nothing to review.`);
    return;
  }

  const agents = opts.all
    ? [...ALL_AGENTS]
    : opts.agents
      ? opts.agents
      : selectReviewers(scope.files);

  if (agents.length === 0 && !opts.ultra) {
    console.log(
      `Changed ${scope.files.length} file(s) (${scope.scopeLabel}), none in code-review paths (e.g. docs/design only). Skipping Claude review.`,
    );
    return;
  }

  if (opts.fromHook && scope.cacheable) {
    const cached = readLastPassed();
    if (isCacheHit(cached, { head: scope.head, baseSha: scope.baseSha, agents })) {
      console.log(
        `[claude-review] HEAD ${scope.head.slice(0, 8)} already passed (${agents.join(", ")}) at ${cached.timestamp} — skipping.`,
      );
      return;
    }
  }

  for (const agent of agents) {
    const agentFile = join(REPO_ROOT, ".claude", "agents", `${agent}.md`);
    if (!existsSync(agentFile)) {
      throw new Error(`Missing agent definition: ${agentFile}`);
    }
  }

  const pre = opts.noChecks ? { ok: true, warnings: [] } : runPreChecks(scope.files, opts.dryRun);
  for (const w of pre.warnings) console.warn(`WARNING: ${w}`);
  if (!pre.ok) {
    console.error("Local deterministic pre-check failed. Fix test failures before running Claude review.");
    process.exit(1);
  }

  const claudeBin = resolveClaudeBinary();

  if (opts.ultra) {
    const code = await runUltraReview(claudeBin, scope, opts.dryRun);
    process.exit(code);
  }

  console.log(`Scope:     ${scope.scopeLabel} (${scope.files.length} files)`);
  console.log(`Reviewers: ${agents.join(", ")}`);
  console.log(`Claude:    ${claudeBin}`);

  if (opts.dryRun) {
    for (const agent of agents) {
      const args = buildClaudeArgs(agent, opts);
      const scoped = filesForAgent(agent, scope.files);
      const diffLen = collectDiffForFiles(scope, scoped.length ? scoped : scope.files).length;
      console.log(`\n[dry-run] ${agent}:`);
      console.log(`  cmd:   ${claudeBin} ${args.join(" ")}`);
      console.log(`  files: ${scoped.join(", ") || "(all)"}`);
      console.log(`  diff:  ${diffLen} chars attached on stdin`);
    }
    return;
  }

  console.log(`\nRunning ${agents.length} strictly read-only Claude reviewer(s) in parallel...\n`);
  const results = await Promise.all(
    agents.map((agent) => runSingleReviewer(claudeBin, agent, opts, scope)),
  );

  const generatedAt = new Date().toISOString();
  const report = formatConsolidatedReport({
    scope,
    results,
    warnings: pre.warnings,
    generatedAt,
  });

  mkdirSync(REVIEWS_DIR, { recursive: true });
  const stamp = generatedAt.replace(/[:.]/g, "-").slice(0, 19);
  const safeBranch = scope.branch.replace(/[^a-zA-Z0-9._-]+/g, "_");
  const archivedReport = join(REVIEWS_DIR, `${safeBranch}-${stamp}.md`);
  writeFileSync(LATEST_REPORT, report, "utf8");
  writeFileSync(archivedReport, report, "utf8");

  console.log(report);
  console.log(`Saved report: .reviews/latest.md (archived: .reviews/${safeBranch}-${stamp}.md)`);

  const invalidResult = results.find((r) => !r.ok || !r.parsed.valid);
  const criticalResult = results.find((r) => r.parsed.hasCritical);

  if (invalidResult || criticalResult) {
    if (invalidResult && !criticalResult) {
      console.error(
        `\nBLOCKED: Reviewer \`${invalidResult.agent}\` exited with code ${invalidResult.code} or returned an incomplete report (missing \`### 🔴 Critical\` or \`**Verdict:**\`). Failing closed.`,
      );
    } else {
      console.error("\nBLOCKED: One or more reviewers reported a 🔴 Critical issue.");
    }
    console.error("Tip: Ask Antigravity to fix the findings in .reviews/latest.md");
    process.exit(1);
  }

  if (scope.cacheable && scope.head && scope.baseSha) {
    writeLastPassed({
      head: scope.head,
      base: scope.base,
      baseSha: scope.baseSha,
      mergeBaseSha: scope.mergeBaseSha || "",
      agents,
      timestamp: generatedAt,
    });
  }
  console.log("\nPASSED: No 🔴 Critical findings.");
}

const isEntry =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
