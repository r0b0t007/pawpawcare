# Mobile Agent Testers (Pre-Release Exploratory QA)

PawPawCare integrates [`pierridotite/mobile-agent-testers`](https://github.com/pierridotite/mobile-agent-testers)
as an on-demand (`workflow_dispatch`) GitHub Actions workflow that runs
headless Claude QA agents across real **Android emulators** (in parallel),
**iOS Simulators** (sharing one macOS runner sequentially), and **mobile Web**
before preview or store releases.

## What It Catches

- **Real iOS Simulator behavior** (native date pickers, sheets, Dynamic Type,
  notch/home-bar overlap) that cannot be verified on a Windows dev machine.
- **EN / FR / ES localization regressions** (untranslated strings, clipped
  labels, date formatting) across real phone dimensions.
- **200% font scale & compact screen clipping** (iPhone SE, Pixel 7 @ 200%).
- **Optional Maestro trace export (`replay_path=true`)**: compiles Android
  agent sessions into repeatable Maestro flows using Explore-Compile-Replay.

## One-Time Setup

Add a dedicated, low-limit pay-as-you-go Anthropic API key as a GitHub Actions
repository secret:

1. Create an API key at [console.anthropic.com](https://console.anthropic.com)
   (never use a consumer Claude Pro/Max OAuth token in CI).
2. Add it in GitHub: **Settings → Secrets and variables → Actions → New repository secret**:
   - Name: `ANTHROPIC_API_KEY`
   - Value: `sk-ant-...`

No other secrets are needed. Because this repository is public, GitHub-hosted
Linux and macOS runner minutes are free.

## Running a Pre-Release Sweep

From **GitHub → Actions → Mobile Agent Testers → Run workflow**, or via CLI:

```bash
# Default 4-persona sweep (iPhone SE en-US 200%, iPhone 16 fr-FR, Pixel 7 es-ES 200%, Pixel 7 en-US)
gh workflow run mobile-agent-testers.yml

# Single fast smoke check on iPhone SE only
gh workflow run mobile-agent-testers.yml \
  -f android_personas=none \
  -f ios_personas=se-en-a11y \
  -f max_budget_usd=1.50

# Android exploration + compile & replay Maestro traces ($0 on replay)
gh workflow run mobile-agent-testers.yml \
  -f android_personas=pixel-en-core \
  -f ios_personas=none \
  -f replay_path=true

# Test new-user Welcome & Signup flow instead of auto-signing into the seeded account
gh workflow run mobile-agent-testers.yml \
  -f setup_brief=none

# Read-only mobile WebKit check against a preview URL (or pawpawcare.app; never submits waitlist)
gh workflow run mobile-agent-testers.yml \
  -f android_personas=none \
  -f ios_personas=none \
  -f web_personas=web-en \
  -f web_url=https://pawpawcare.app
```

## Reading Results

1. Open the finished workflow run in GitHub Actions — the consolidated
   **`SUMMARY.md`** renders directly in the run summary (`Consolidate SUMMARY.md`).
2. Download `agent-test-summary`, `results-ios` (all iOS personas, which share a
   single Apple Silicon macOS runner — `macos-26` by default, with `macos-15`
   selectable via `ios_runner` — to avoid repeated macOS arm64 queue delays), or
   individual `results-<persona>` artifacts to inspect numbered PNG screenshots,
   `report.md`, `findings.json`, and (when `replay_path=true`) compiled Maestro
   traces.

## Safety & Isolation Guarantees

- **Zero production API, Sentry, or EAS Observe traffic on mobile runs:** Every
  Android and iOS job boots a fresh ephemeral Laravel + SQLite API on
  `127.0.0.1:8080` seeded by `backend/database/seeders/E2eSeeder.php`
  (allow-listed to `local` and `testing` on both runtime and config env, plus
  `E2E_SEEDING=1`). Both E2E builds set `EXPO_PUBLIC_SENTRY_DSN=off` and
  `SENTRY_DISABLE_AUTO_UPLOAD=true`, and `api.pawpawcare.app`,
  `o4512223191105536.ingest.us.sentry.io`, `o.expo.dev`, `u.expo.dev`, and
  analytics hosts are always blocked at DNS and firewall level.
- **Read-only web persona:** The opt-in `web-en` persona always runs with
  `tests/mobile-agents/WEB_BRIEF.md`, which prohibits submitting the waitlist
  form on any URL; `plan` rejects custom briefs or `bug_report` overrides when
  `web_personas` is enabled.
- **Zero EAS fingerprint impact:** Both E2E builds compile directly in GitHub
  Actions via Expo CNG with `ENVIRONMENT=e2e`. `frontend/eas.json` is
  untouched, and `frontend/app.config.js` returns the base `app.json` config
  unchanged whenever `ENVIRONMENT !== 'e2e'`.
- **Prompt-injection & secret guards:** `bug_report` accepts maintainer-typed
  repro steps only (public GitHub issue URLs / `#N` references are rejected by
  `plan`), `ANTHROPIC_API_KEY` is scoped only to persona execution steps (the
  iOS job builds and runs personas on the same macOS runner to avoid
  double-queuing macOS arm64 capacity, with lockfile pinning and step-scoped
  `env`), and a best-effort pre-upload scan blocks artifacts containing
  plain-text `sk-ant-...` key strings. Use a dedicated, low-spend-limit API key
  as the primary mitigation.
- **Budget & concurrency caps:** `max_budget_usd` defaults to `$2.00` per
  persona (hard `$8` ceiling for the 4-persona sweep; typical Sonnet runs spend
  `$0.40–$0.80` per persona), and a `concurrency:` group prevents accidental
  duplicate runs.
- **Supply-chain pinning:** Every third-party GitHub Action, external repo
  checkout (`pierridotite/mobile-agent-testers`,
  `pierridotite/explore-compile-replay`), `@anthropic-ai/claude-code`,
  `pillow`, `playwright`, and Maestro (`cli-2.12.1` zip SHA-256) is pinned.
