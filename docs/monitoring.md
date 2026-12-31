# Monitoring

Everything alerts through Sentry (org `pawpawcare`, project `pawpawcare-api`). The **"Downtime and missed crons"** alert emails active members when any monitor below goes down or misses a check-in, and again when it recovers.

| Monitor | Kind | What fails it |
|---|---|---|
| API health: `GET https://api.pawpawcare.app/health` every 60 s | Uptime | 3 failed checks in a row (timeout 10 s). `/health` is 503 unless the app can sign logins, reach the database, and write a fresh file to `storage/` (catches a full disk or inode quota). The reason is logged as "Health check degraded: …" (to Sentry only when the disk is the problem), never returned. A broken disk or database still answers 503, never 500. Limited to 10 requests/min per IP; the database probe gives up after 3 s. |
| Website: `GET https://pawpawcare.app/` every 5 min | Uptime | 2 failed checks in a row. |
| `reminders:send`, every minute | Cron (`->sentryMonitor()` in `routes/console.php`) | No check-in within 5 minutes, i.e. the cPanel `schedule:run` cron stopped. |
| `backup:run`, nightly at 03:15 | Cron | Missed or failed DB backup run (see `docs/backups.md`). |
| `uploads:backup`, nightly at 03:30 | Cron | Missed or failed incremental R2 uploads backup run (see `docs/backups.md`). |

Errors and the "high priority issues" alerts are separate and cover crashes in the app and the API.

**When you add a cron monitor**, connect it to the "Downtime and missed crons" alert (Sentry → Alerts → edit → Sources). A monitor with no alert connected sends nothing. The `backup:run` and `uploads:backup` monitors are created by their first scheduled runs.
