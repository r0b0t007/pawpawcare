# Mobile Agent Testers (Pre-Release Exploratory QA)

PawPawCare integrates [`pierridotite/mobile-agent-testers`](https://github.com/pierridotite/mobile-agent-testers)
as an on-demand (`workflow_dispatch`) GitHub Actions workflow that runs
parallel headless Claude QA agents across real **Android emulators** and
**iOS Simulators** before preview or store releases.

## What It Catches

- **Real iOS Simulator behavior** (native date pickers, sheets, Dynamic Type,
  notch/home-bar overlap) that cannot be verified on a Windows dev machine.
- **EN / FR / ES localization regressions** (untranslated strings, clipped
  labels, date formatting) across real phone dimensions.
- **200% font scale & compact screen clipping** (iPhone SE, Pixel 7 @ 200%).
- **Optional Maestro trace export (`replay_path=true`)**: compiles Android
  agent sessions into repeatable Maestro flows using Explore-Compile-Replay.

## One-Time Setup

Add a pay-as-you-go Anthropic API key as a GitHub Actions repository secret:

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

# Also test pawpawcare.app in mobile WebKit
gh workflow run mobile-agent-testers.yml \
  -f android_personas=none \
  -f ios_personas=none \
  -f web_personas=web-en
```

## Reading Results

1. Open the finished workflow run in GitHub Actions — the consolidated
   **`SUMMARY.md`** renders directly in the run summary (`Consolidate SUMMARY.md`).
2. Download `agent-test-summary` or individual `results-<persona>` artifacts to
   inspect numbered PNG screenshots, `report.md`, `findings.json`, and
   (when `replay_path=true`) compiled Maestro traces.

## Safety & Isolation Guarantees

- **Zero production traffic:** Every test job boots a fresh ephemeral
  Laravel + SQLite API on `127.0.0.1:8080` seeded by
  `backend/database/seeders/E2eSeeder.php` (which throws if `APP_ENV=production`),
  and `api.pawpawcare.app` plus analytics hosts are blocked at DNS and firewall
  level inside every runner.
- **Zero EAS fingerprint impact:** Both E2E builds compile directly in GitHub
  Actions via Expo CNG with `ENVIRONMENT=e2e` and `SENTRY_DISABLE_AUTO_UPLOAD=true`.
  `frontend/eas.json` is untouched, and `frontend/app.config.js` returns the
  base `app.json` config unchanged whenever `ENVIRONMENT !== 'e2e'`.
- **Budget caps:** `max_budget_usd` defaults to `$2.00` per persona (hard `$8`
  ceiling for the 4-persona sweep; typical Sonnet runs spend `$0.40–$0.80` per
  persona).
- **Supply-chain pinning:** Every third-party GitHub Action and the upstream
  `pierridotite/mobile-agent-testers` and `pierridotite/explore-compile-replay`
  checkouts are pinned to full 40-character commit SHAs.
