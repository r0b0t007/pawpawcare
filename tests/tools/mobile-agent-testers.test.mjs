import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const MAT_DIR = path.join(ROOT, 'tests', 'mobile-agents');
const WORKFLOW_PATH = path.join(ROOT, '.github', 'workflows', 'mobile-agent-testers.yml');

const VALID_IOS_TEXT_SIZES = new Set([
  'extra-small',
  'small',
  'medium',
  'large',
  'extra-large',
  'extra-extra-large',
  'extra-extra-extra-large',
  'accessibility-medium',
  'accessibility-large',
  'accessibility-extra-large',
  'accessibility-extra-extra-large',
  'accessibility-extra-extra-extra-large',
]);

describe('mobile-agent-testers pilot configuration', () => {
  it('defines valid, unique PawPawCare personas covering Android, iOS, locales, and 200% scaling', () => {
    const personas = JSON.parse(fs.readFileSync(path.join(MAT_DIR, 'personas.json'), 'utf8'));
    assert.ok(Array.isArray(personas) && personas.length >= 4);

    const ids = new Set();
    const platforms = new Set();
    const locales = new Set();

    for (const p of personas) {
      assert.match(p.id, /^[a-z0-9-]+$/);
      assert.ok(!ids.has(p.id), `duplicate persona id: ${p.id}`);
      ids.add(p.id);

      assert.ok(['android', 'ios', 'web'].includes(p.platform), `invalid platform on ${p.id}`);
      platforms.add(p.platform);
      assert.match(p.locale, /^[a-z]{2}-[A-Z]{2}$/, `invalid locale on ${p.id}`);
      locales.add(p.locale);
      assert.ok(typeof p.profile === 'string' && p.profile.length > 10);
      assert.ok(typeof p.goal === 'string' && p.goal.length > 10);
      assert.ok(Array.isArray(p.geo) && p.geo.length === 2);

      if (p.platform === 'ios') {
        assert.ok(VALID_IOS_TEXT_SIZES.has(p.device.text_size), `invalid iOS text_size on ${p.id}`);
      }
      if (p.platform === 'android') {
        assert.ok(p.device.font_scale >= 0.85 && p.device.font_scale <= 2.0, `invalid font_scale on ${p.id}`);
      }
      if (p.platform === 'web') {
        assert.match(p.goal, /without submitting/i, 'web persona must not submit live waitlist forms');
      }
    }

    assert.ok(platforms.has('android'));
    assert.ok(platforms.has('ios'));
    assert.ok(locales.has('en-US'));
    assert.ok(locales.has('fr-FR'));
    assert.ok(locales.has('es-ES'));
  });

  it('defines a schema-valid fixture with no embedded secrets', () => {
    const raw = fs.readFileSync(path.join(MAT_DIR, 'fixtures', 'pawpawcare.json'), 'utf8');
    const fixture = JSON.parse(raw);

    assert.deepEqual(
      Object.keys(fixture).sort(),
      ['android', 'app_id', 'ios', 'setup_brief'],
    );
    assert.equal(fixture.app_id, 'com.pawpawcare.app');
    assert.equal(fixture.setup_brief, 'briefs/pawpawcare_setup.md');
    assert.ok(Array.isArray(fixture.android.permissions) && fixture.android.permissions.length > 0);
    assert.ok(Array.isArray(fixture.ios.permissions) && fixture.ios.permissions.length > 0);
    assert.doesNotMatch(raw, /password|secret|token/i);
  });

  it('ships PawPawCare mobile, web, and setup briefs', () => {
    const brief = fs.readFileSync(path.join(MAT_DIR, 'BRIEF.md'), 'utf8');
    const webBrief = fs.readFileSync(path.join(MAT_DIR, 'WEB_BRIEF.md'), 'utf8');
    const setupBrief = fs.readFileSync(path.join(MAT_DIR, 'setup_brief.md'), 'utf8');

    assert.match(brief, /findings\.json/);
    assert.match(brief, /report\.md/);
    assert.match(brief, /Milo/);
    assert.match(webBrief, /NEVER submit the waitlist form/i);
    assert.match(webBrief, /findings\.json/);
    assert.match(setupBrief, /setup_ctl\.py/);
    assert.match(setupBrief, /test_account\.md/);
    assert.match(setupBrief, /done "Dashboard"/);
  });
});

describe('mobile-agent-testers GitHub Actions workflow', () => {
  const workflow = fs.readFileSync(WORKFLOW_PATH, 'utf8');

  it('is strictly manual dispatch with minimal permissions, concurrency, and timeouts', () => {
    assert.match(workflow, /^\s*workflow_dispatch:/m);
    assert.doesNotMatch(workflow, /^\s*(push|pull_request|schedule):/m);
    assert.match(workflow, /permissions:\s*\n\s+contents:\s*read/);
    assert.doesNotMatch(workflow, /issues:\s*read/);
    assert.match(workflow, /^concurrency:/m);
    assert.match(workflow, /timeout-minutes:/);
  });

  it('pins all third-party actions, external checkouts, and agent tool packages', () => {
    const usesMatches = [...workflow.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    assert.ok(usesMatches.length > 0);
    for (const ref of usesMatches) {
      if (ref.startsWith('actions/')) continue;
      assert.match(
        ref,
        /@[0-9a-f]{40}$/,
        `Third-party action must be SHA-pinned: ${ref}`,
      );
    }

    // Match every `repository: ...` followed by `ref: <anything>` so mutable refs
    // like `ref: main` are caught instead of skipped.
    const externalRefs = [...workflow.matchAll(/repository:\s*([^\s]+)\s*\n\s+ref:\s*(\S+)/g)];
    assert.ok(externalRefs.length >= 6, `Expected >= 6 external checkouts, got ${externalRefs.length}`);
    for (const [, repo, ref] of externalRefs) {
      assert.match(ref, /^[0-9a-f]{40}$/, `External checkout ${repo} must be pinned to a 40-char SHA, got ${ref}`);
    }

    assert.match(workflow, /CLAUDE_CODE_VERSION:\s*"[0-9]+\.[0-9]+\.[0-9]+"/);
    assert.match(workflow, /PILLOW_VERSION:\s*"[0-9]+\.[0-9]+\.[0-9]+"/);
    assert.match(workflow, /PNPM_VERSION:\s*"[0-9]+\.[0-9]+\.[0-9]+"/);
    assert.match(workflow, /MAESTRO_ZIP_SHA256:\s*"[0-9a-f]{64}"/);
    assert.doesNotMatch(workflow, /get\.maestro\.mobile\.dev\s*"?\s*\|\s*bash/);
    assert.doesNotMatch(workflow, /pnpm@10\b/);
  });

  it('isolates production API, Sentry, and Expo Observe/Updates, uses SECRET_KEY + E2E_SEEDING + storage:link, and enforces read-only web runs', () => {
    const reqHostsMatch = workflow.match(/REQUIRED_BLOCK_HOSTS:\s*"([^"]+)"/);
    assert.ok(reqHostsMatch, 'REQUIRED_BLOCK_HOSTS must be defined');
    const reqHosts = new Set(reqHostsMatch[1].split(/\s+/));
    for (const host of [
      'api.pawpawcare.app',
      'o4512223191105536.ingest.us.sentry.io',
      'sentry.io',
      'o.expo.dev',
      'u.expo.dev',
    ]) {
      assert.ok(reqHosts.has(host), `REQUIRED_BLOCK_HOSTS must contain ${host}`);
    }
    assert.match(workflow, /BRIEF:\s*briefs\/pawpawcare_web\.md/);
    assert.match(workflow, /if \[ -n "\$BUG_REPORT" \] \|\| \{ \[ "\$BRIEF" != "briefs\/pawpawcare\.md" \] && \[ "\$BRIEF" != "briefs\/pawpawcare_web\.md" \]; \}; then/);
    assert.match(workflow, /merge-multiple:\s*true/);
    assert.equal(
      (workflow.match(/cp -R "results\/\$PERSONA" "upload\/\$PERSONA"/g) || []).length,
      3,
      'Android, iOS, and Web jobs must all stage results under upload/<persona>',
    );
    assert.match(workflow, /GRADLE_OPTS:\s*"-Xmx4g -XX:MaxMetaspaceSize=1g"/);
    assert.match(workflow, /--no-daemon/);
    assert.doesNotMatch(workflow, /^\s*build-ios:/m, 'iOS build and persona runs should share one macOS runner');
    assert.match(workflow, /ios_runner:\s*\n[\s\S]*?type:\s*choice\s*\n\s+default:\s*"macos-26"/);
    assert.match(workflow, /runs-on:\s*\$\{\{\s*inputs\.ios_runner\s*\}\}/);
    assert.doesNotMatch(workflow, /ExpoObserve\.podspec/, 'ExpoObserve Swift 5 mode is handled by frontend/plugins/withExpoObserveSwift5.js');
    const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'frontend', 'app.json'), 'utf8'));
    const pluginNames = (appJson.expo?.plugins || []).map((p) => (Array.isArray(p) ? p[0] : p));
    assert.ok(
      pluginNames.includes('./plugins/withExpoObserveSwift5'),
      'frontend/app.json must register ./plugins/withExpoObserveSwift5 once the CI podspec workaround is removed',
    );
    assert.match(
      workflow,
      /expo-modules-jsi\/apple\/Sources\/ExpoModulesJSI\/Runtime\/Values\/JavaScriptObject\.swift/,
      'iOS Simulator build should include the ephemeral expo/expo#52754 workaround for Xcode 26.2/26.3',
    );
    assert.match(workflow, /UncheckedSendable\(slot\)/);
    assert.match(workflow, /CODE_SIGN_IDENTITY=-\s+CODE_SIGNING_REQUIRED=NO\s+CODE_SIGNING_ALLOWED=YES/);
    assert.match(workflow, /codesign --verify "\$APP_BUNDLE"/);
    assert.match(workflow, /migrate:fresh/);
    assert.match(workflow, /db_env\.pop\("ANTHROPIC_API_KEY", None\)/);
    assert.match(workflow, /def to_env_str\(val, default=""\):/);
    assert.match(workflow, /start_new_session=True/);
    assert.match(workflow, /os\.killpg\(proc\.pid, signal\.SIGTERM\)/);
    assert.match(workflow, /"simctl",\s*action,\s*udid/);
    assert.match(workflow, /"shutdown",\s*"delete"/);
    assert.match(workflow, /LEAK=1/);
    assert.match(workflow, /timeout 30 adb logcat -d ReactNativeJS:V AndroidRuntime:E '\*:S' 2>&1 \| tail -n 400/);
    assert.match(workflow, /cp -R results\/\. summary-input\/run\/results\//);
    assert.match(workflow, /python3 scripts\/summarize\.py summary-input > SUMMARY\.md/);
    assert.equal(
      (workflow.match(/EXPO_PUBLIC_SENTRY_DSN:\s*"off"/g) || []).length,
      2,
      'Both Android and iOS E2E builds must set EXPO_PUBLIC_SENTRY_DSN: "off"',
    );
    assert.match(workflow, /SENTRY_DISABLE_AUTO_UPLOAD:\s*"true"/);
    assert.match(workflow, /ENVIRONMENT:\s*e2e/);
    assert.match(workflow, /SECRET_KEY=/);
    assert.doesNotMatch(workflow, /JWT_SECRET=/);
    assert.equal(
      (workflow.match(/CACHE_STORE=file/g) || []).length,
      2,
      'Both Android and iOS API boot steps must set CACHE_STORE=file',
    );
    assert.match(workflow, /php artisan storage:link --force/);
    assert.match(workflow, /E2E_SEEDING=1 php artisan db:seed --class=E2eSeeder --force/);
    assert.doesNotMatch(workflow, /scripts\/bug_report\.sh/);
    assert.doesNotMatch(workflow, /CLAUDE_CODE_OAUTH_TOKEN/);
    assert.doesNotMatch(workflow, /SENTRY_AUTH_TOKEN/);
    assert.doesNotMatch(workflow, /EXPO_TOKEN/);
    assert.doesNotMatch(workflow, /DEPLOY_SSH/);
  });

  it('never interpolates GitHub expressions directly inside run shell commands', () => {
    const lines = workflow.split(/\r?\n/);
    let inRun = false;
    let runIndent = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const runMatch = line.match(/^(\s*)run:\s*(.*)$/);
      if (runMatch) {
        const [, indent, rest] = runMatch;
        assert.doesNotMatch(rest, /\$\{\{/, `Inline GitHub expression at line ${i + 1}`);
        inRun = /^[|>][+-]?$/.test(rest.trim());
        runIndent = indent.length;
        continue;
      }
      if (inRun) {
        if (line.trim() === '') continue;
        const curIndent = line.match(/^(\s*)/)[1].length;
        if (curIndent <= runIndent) {
          inRun = false;
        } else {
          assert.doesNotMatch(line, /\$\{\{/, `Inline GitHub expression inside run block at line ${i + 1}`);
        }
      }
    }
  });
});
