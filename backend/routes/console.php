<?php

use App\Support\Backups;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

// Scan for due reminders every minute. Requires a cron entry running
// `php artisan schedule:run` in production (or `php artisan schedule:work` in dev).
// Sentry Crons check-in: the only alarm if the cPanel cron stops running
// (reminders are the core feature). Inert without SENTRY_LARAVEL_DSN.
Schedule::command('reminders:send')->everyMinute()->withoutOverlapping()
    ->sentryMonitor(checkInMargin: 5, maxRuntime: 10, failureIssueThreshold: 3, recoveryThreshold: 1);

// Nightly maintenance jobs are staggered off 00:00 UTC so they never pile on
// Namecheap's CloudLinux entry-process ceiling alongside hourly / 15-min runs.

// Keep refresh_tokens, password_reset_codes and email_verification_codes bounded.
Schedule::command('auth:prune-tokens')->dailyAt('01:10')->withoutOverlapping();

// Sweep uploaded images that are no longer referenced (e.g. abandoned picks).
Schedule::command('uploads:prune')->dailyAt('01:35')->withoutOverlapping();

// Permanently purge accounts whose 30-day deletion grace period has passed.
Schedule::command('accounts:purge-deleted')->dailyAt('02:05')->withoutOverlapping();

// Recompute per-pet weekly care streaks and award new milestones.
Schedule::command('gamification:nightly')->dailyAt('02:25')->withoutOverlapping();

// Birthday / gotcha-day / weekly-recap pushes at each user's LOCAL hour —
// hourly at :05 (off :00 so it doesn't collide with subscriptions:reconcile);
// the engagement_pushes unique ledger makes reruns no-ops.
Schedule::command('engagement:send')->hourlyAt(5)->withoutOverlapping(55);

// RevenueCat: retry webhook events that failed, and sync from RevenueCat's API
// what webhooks can't settle alone (transfers, plan changes). The daily sweep
// re-checks users near expiry / with billing issues and prunes the ledger.
Schedule::command('subscriptions:reconcile')->everyFifteenMinutes()->withoutOverlapping();
Schedule::command('subscriptions:reconcile --sweep')->dailyAt('04:40')->withoutOverlapping();

// Nightly encrypted backup of the database + local files to Cloudflare R2
// (config/backup.php, docs/backups.md), plus incremental encrypted copies of
// the R2 upload buckets (`uploads:backup`). Clean / prune first so a full
// bucket can't block tonight's run and retention keeps running even if the
// archive password goes missing; monitor later so a missed night alerts the
// same day. Never silently off: until it's configured, an error is logged
// every night.
Schedule::command('backup:clean')->dailyAt('03:00')->withoutOverlapping()
    ->when(fn () => Backups::destinationReady());
Schedule::command('uploads:backup --prune-only')->dailyAt('03:05')->withoutOverlapping()
    ->when(fn () => Backups::destinationReady());
// The lock expires after 2 hours, so a killed run can't block the next night.
Schedule::command('backup:run')->dailyAt('03:15')->withoutOverlapping(120)
    ->when(fn () => Backups::ready())
    ->sentryMonitor(checkInMargin: 30, maxRuntime: 60, failureIssueThreshold: 1, recoveryThreshold: 1);
Schedule::command('uploads:backup')->dailyAt('03:30')->withoutOverlapping(120)
    ->when(fn () => Backups::uploadsReady())
    ->sentryMonitor(checkInMargin: 30, maxRuntime: 60, failureIssueThreshold: 1, recoveryThreshold: 1);
Schedule::call(fn () => Log::error('Upload backups are not configured', ['missing' => Backups::uploadsMissing()]))
    ->name('uploads:backup-not-configured')->dailyAt('03:30')
    ->when(fn () => Backups::ready() && ! Backups::uploadsReady());
Schedule::command('backup:monitor')->dailyAt('09:00')
    ->when(fn () => Backups::ready());
// A killed run leaves the SQL dump (or a temp file) in backup-temp; spatie
// only clears it when the next run starts. Ungated, so it runs even while
// backups are off.
Schedule::command('backup:sweep-temp')->dailyAt('12:00');
Schedule::call(fn () => Log::error('Backups are not configured', ['missing' => Backups::missing()]))
    ->name('backup:not-configured')->dailyAt('03:15')
    ->skip(fn () => Backups::ready());
