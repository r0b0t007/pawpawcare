import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

import {
  ALL_AGENTS,
  DISALLOWED_TOOLS,
  READ_ONLY_TOOLS,
  REPO_ROOT,
  buildClaudeArgs,
  buildReviewPrompt,
  checkEasignoreSafety,
  detectFingerprintSensitive,
  filesForAgent,
  formatConsolidatedReport,
  isCacheHit,
  parseArgs,
  parseCmdShimTarget,
  parsePrePushUpdates,
  parseReviewOutput,
  selectReviewers,
  shouldSkipHookPush,
} from "../../tools/claude-review.mjs";

describe("agent definitions & .easignore safety", () => {
  for (const agent of ALL_AGENTS) {
    it(`.claude/agents/${agent}.md exists`, () => {
      assert.equal(existsSync(join(REPO_ROOT, ".claude", "agents", `${agent}.md`)), true);
    });
  }

  it("current .easignore passes all secret and build-artifact safety checks", () => {
    assert.deepEqual(checkEasignoreSafety(), []);
  });
});

describe("selectReviewers", () => {
  it("routes backend API changes to security-reviewer", () => {
    assert.deepEqual(
      selectReviewers(["backend/app/Http/Controllers/PetController.php", "backend/routes/api.php"]),
      ["security-reviewer"],
    );
  });

  it("routes frontend changes to mobile-reviewer", () => {
    assert.deepEqual(
      selectReviewers(["frontend/src/context/DataContext.js", "frontend/src/i18n/fr.json"]),
      ["mobile-reviewer"],
    );
  });

  it("routes website, Blade views, CI, .claude/agents, and .easignore to web-ci-reviewer", () => {
    assert.deepEqual(
      selectReviewers([
        "website/style.css",
        "backend/resources/views/share.blade.php",
        ".github/workflows/ci.yml",
        ".claude/agents/mobile-reviewer.md",
        ".easignore",
        "review.cmd",
      ]),
      ["web-ci-reviewer"],
    );
  });

  it("selects multiple reviewers in deterministic order for cross-stack diffs", () => {
    assert.deepEqual(
      selectReviewers([
        "website/index.html",
        "frontend/src/screens/main/DashboardScreen.js",
        "backend/app/Models/Pet.php",
      ]),
      ["security-reviewer", "mobile-reviewer", "web-ci-reviewer"],
    );
  });

  it("returns empty array for docs-only or design-only changes", () => {
    assert.deepEqual(selectReviewers(["README.md", "docs/monitoring.md", "design/lively/README.md"]), []);
  });
});

describe("filesForAgent & fingerprint detection", () => {
  it("scopes files per reviewer cleanly (including .claude/agents/)", () => {
    const files = [
      "backend/app/Models/Pet.php",
      "backend/resources/views/export.blade.php",
      "frontend/src/App.js",
      "website/_headers",
      ".claude/agents/mobile-reviewer.md",
    ];
    assert.deepEqual(filesForAgent("security-reviewer", files), ["backend/app/Models/Pet.php"]);
    assert.deepEqual(filesForAgent("mobile-reviewer", files), ["frontend/src/App.js"]);
    assert.deepEqual(filesForAgent("web-ci-reviewer", files), [
      "backend/resources/views/export.blade.php",
      "website/_headers",
      ".claude/agents/mobile-reviewer.md",
    ]);
  });

  it("flags EAS fingerprint-sensitive files", () => {
    assert.deepEqual(
      detectFingerprintSensitive([
        "frontend/src/App.js",
        "frontend/eas.json",
        "frontend/modules/exact-alarms/android/ExactAlarmsModule.kt",
      ]),
      ["frontend/eas.json", "frontend/modules/exact-alarms/android/ExactAlarmsModule.kt"],
    );
  });
});

describe("parseCmdShimTarget", () => {
  it("resolves bundled claude.exe from npm claude.cmd shim", () => {
    const shim = [
      "@ECHO off",
      "GOTO start",
      ":start",
      '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*',
    ].join("\r\n");
    const shimPath = resolve("C:/Users/Test/AppData/Roaming/npm/claude.cmd");
    const expected = resolve(
      "C:/Users/Test/AppData/Roaming/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe",
    );
    assert.equal(parseCmdShimTarget(shim, shimPath), expected);
  });

  it("returns null when shim has no .exe target", () => {
    assert.equal(parseCmdShimTarget("@echo off\nnode cli.js", "C:/npm/claude.cmd"), null);
  });
});

describe("buildClaudeArgs & buildReviewPrompt", () => {
  it("restricts built-in tools to Read,Grep,Glob with dontAsk (no Bash, no Edit/Write, no plan mode)", () => {
    const args = buildClaudeArgs("mobile-reviewer", {
      model: "opus",
      effort: "high",
      maxBudgetUsd: "2.5",
    });
    assert.ok(args.includes("-p"));
    assert.ok(args.includes("--agent"));
    assert.ok(args.includes("mobile-reviewer"));
    assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
    assert.equal(args[args.indexOf("--permission-prompts") + 1], "none");
    assert.equal(args[args.indexOf("--tools") + 1], READ_ONLY_TOOLS);
    assert.equal(args[args.indexOf("--allowed-tools") + 1], READ_ONLY_TOOLS);
    assert.equal(args[args.indexOf("--disallowed-tools") + 1], DISALLOWED_TOOLS);
    assert.ok(!args.includes("plan"));
    assert.ok(args.includes("--no-session-persistence"));
    assert.equal(args[args.indexOf("--max-budget-usd") + 1], "2.5");
  });

  it("embeds scoped file list and inline diff text in prompt", () => {
    const prompt = buildReviewPrompt({
      agent: "mobile-reviewer",
      scopeLabel: "branch fix/p0 vs main",
      files: ["frontend/src/App.js", "backend/routes/api.php"],
      diffText: "diff --git a/frontend/src/App.js b/frontend/src/App.js\n+console.log('hi');",
    });
    assert.match(prompt, /frontend\/src\/App\.js/);
    assert.doesNotMatch(prompt, /backend\/routes\/api\.php/);
    assert.match(prompt, /\+console\.log\('hi'\);/);
  });
});

describe("parseReviewOutput (fail-closed & top-level bullet counting)", () => {
  it("counts only top-level bullets per severity and ignores placeholder None bullets", () => {
    const sample = `
## Mobile Review

**Scope:** frontend/src/context/DataContext.js

### 🔴 Critical
- None.

### 🟠 Warning
- frontend/src/context/DataContext.js:997 — expenses dropped
  - Sub-detail line
  - Fix: preserve existing.expenses
- frontend/src/hooks/useGamification.js:27 — missing userId key
  - Fix: add userId

### 🟡 Note
- Consider extracting helper

**Verdict:** Safe to merge after warnings addressed.
`;
    const parsed = parseReviewOutput(sample);
    assert.equal(parsed.valid, true);
    assert.equal(parsed.critical, 0);
    assert.equal(parsed.warning, 2);
    assert.equal(parsed.note, 1);
    assert.equal(parsed.hasCritical, false);
    assert.equal(parsed.verdict, "Safe to merge after warnings addressed.");
  });

  it("flags hasCritical when a real critical bullet exists", () => {
    const sample = `
### 🔴 Critical
- backend/app/Http/Controllers/PetController.php:42 — IDOR allows reading another user's pet

**Verdict:** Blockers remain.
`;
    const parsed = parseReviewOutput(sample);
    assert.equal(parsed.valid, true);
    assert.equal(parsed.critical, 1);
    assert.equal(parsed.hasCritical, true);
  });

  it("flags hasCritical on numbered lists, + bullets, and plain prose inside Critical (fail-closed)", () => {
    const numbered = `
### 🔴 Critical
1. backend/app/Http/Controllers/PetController.php:42 — IDOR allows reading another user's pet

**Verdict:** Blockers remain.
`;
    assert.equal(parseReviewOutput(numbered).critical, 1);
    assert.equal(parseReviewOutput(numbered).hasCritical, true);

    const prose = `
### 🔴 Critical
**\`tools/claude-review.mjs:10\`** — Fails open on git error.

**Verdict:** Blockers remain.
`;
    assert.equal(parseReviewOutput(prose).critical, 1);
    assert.equal(parseReviewOutput(prose).hasCritical, true);
  });

  it("fails closed (valid: false) when Verdict or Critical heading is missing", () => {
    assert.equal(parseReviewOutput("Looks good!").valid, false);
    assert.equal(parseReviewOutput("### 🔴 Critical\nNone.\n").valid, false);
    assert.equal(parseReviewOutput("**Verdict:** Safe to merge.").valid, false);
    assert.equal(parseReviewOutput("").valid, false);
  });
});

describe("pre-push stdin parsing & cache validation", () => {
  it("parses ref updates and skips tag-only and branch-delete pushes", () => {
    assert.equal(
      shouldSkipHookPush("refs/tags/v1.0.2 abc123 refs/tags/v1.0.2 0000000000000000000000000000000000000000\n"),
      true,
    );
    assert.equal(
      shouldSkipHookPush("(delete) 0000000000000000000000000000000000000000 refs/heads/old abc123\n"),
      true,
    );
    const updates = parsePrePushUpdates("refs/heads/fix/p0 aaa111 refs/heads/fix/p0 bbb222\n");
    assert.equal(updates.length, 1);
    assert.equal(updates[0].localSha, "aaa111");
    assert.equal(updates[0].remoteSha, "bbb222");
    assert.equal(shouldSkipHookPush("refs/heads/fix/p0 aaa111 refs/heads/fix/p0 bbb222\n"), false);
  });

  it("invalidates pass cache when baseSha changes unless covered by mergeBaseSha superset", () => {
    const cached = { head: "aaa", baseSha: "base1", mergeBaseSha: "mb1", agents: ["mobile-reviewer"] };
    assert.equal(isCacheHit(cached, { head: "aaa", baseSha: "base1", agents: ["mobile-reviewer"] }), true);
    assert.equal(
      isCacheHit(cached, { head: "aaa", baseSha: "remote1", agents: ["mobile-reviewer"] }, () => true),
      true,
    );
    assert.equal(
      isCacheHit(cached, { head: "aaa", baseSha: "base2", agents: ["mobile-reviewer"] }, () => false),
      false,
    );
    assert.equal(isCacheHit(cached, { head: "bbb", baseSha: "base1", agents: ["mobile-reviewer"] }), false);
  });
});

describe("parseArgs & report formatting", () => {
  it("parses flags accurately", () => {
    const opts = parseArgs(["--staged", "--agents", "mobile-reviewer,web-ci-reviewer", "--dry-run", "--effort", "medium"]);
    assert.equal(opts.mode, "staged");
    assert.deepEqual(opts.agents, ["mobile-reviewer", "web-ci-reviewer"]);
    assert.equal(opts.dryRun, true);
    assert.equal(opts.effort, "medium");
  });

  it("marks invalid reports as ERROR in consolidated report table", () => {
    const md = formatConsolidatedReport({
      scope: { scopeLabel: "branch fix/test vs main", branch: "fix/test", head: "abcdef123456", files: ["a.js"] },
      warnings: [],
      generatedAt: "2026-12-27T15:00:00.000Z",
      results: [
        {
          agent: "mobile-reviewer",
          ok: true,
          durationMs: 4200,
          output: "## Mobile Review\n\n### 🔴 Critical\nNone.\n\n**Verdict:** Safe to merge.",
          parsed: { critical: 0, warning: 1, note: 0, valid: true, hasCritical: false, verdict: "Safe to merge." },
        },
        {
          agent: "web-ci-reviewer",
          ok: false,
          durationMs: 1200,
          output: "(truncated)",
          parsed: { critical: 0, warning: 0, note: 0, valid: false, hasCritical: false, verdict: "No verdict line found" },
        },
      ],
    });
    assert.match(md, /\| `mobile-reviewer` \| PASS \| 0 \| 1 \| 0 \| 4\.2s \|/);
    assert.match(md, /\| `web-ci-reviewer` \| ERROR \| 0 \| 0 \| 0 \| 1\.2s \|/);
  });

  it("CLI --help exits 0 cleanly", () => {
    const out = execFileSync(process.execPath, ["tools/claude-review.mjs", "--help"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.match(out, /PawPawCare Automated Claude Terminal Reviewer/);
  });
});
