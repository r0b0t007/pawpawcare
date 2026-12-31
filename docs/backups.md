# Backups

Nightly encrypted backups of the production database and user uploads, sent to a private Cloudflare R2 bucket (`pawpawcare-backups`). Database archives are built with `spatie/laravel-backup` (`backend/config/backup.php`); R2 uploads are backed up incrementally as individually encrypted objects (`backend/app/Support/UploadsBackup.php` + `UploadCipher.php`). The R2 disk lives in `backend/config/filesystems.php` (`backups`), and the schedule lives in `backend/routes/console.php`.

Uploads live on R2 since 2026-10-11 ([uploads-r2.md](uploads-r2.md)). Instead of copying every R2 object into every nightly zip, `backup:run` backs up the database (plus the local `storage/app/private` and `storage/app/public` folders, which are empty now), while `uploads:backup` encrypts and copies each new R2 object **once** into `uploads-backup/` in the backups bucket.

## What runs

| When (server time) | Command | What it does |
|---|---|---|
| 03:00 | `backup:clean` | Deletes old database archives (retention below). Never deletes the newest one. |
| 03:05 | `uploads:backup --prune-only` | Marks deleted R2 uploads with tombstones and purges tombstoned encrypted copies once they reach 88 days old. Needs only bucket keys (no archive password). |
| 03:15 | `backup:run` | Dumps the database, zips it with `storage/app/private` and `storage/app/public`, encrypts the zip (AES-256), verifies it opens, and uploads it to `pawpawcare/` in R2. Two tries, a minute apart. |
| 03:30 | `uploads:backup` | Copies each new object in `pawpawcare-documents` and `pawpawcare-media` once, stream-encrypted with libsodium XChaCha20-Poly1305 secretstream, into `uploads-backup/`, reconciles deletion tombstones under `uploads-backup-deleted/`, and purges copies past 88 days. |
| 09:00 | `backup:monitor` | Alerts if the newest database archive is more than a day old or `pawpawcare/` uses more than 8 GB. |
| 12:00 | `backup:sweep-temp` | Deletes any leftovers of a killed backup or restore run in `storage/app/backup-temp/temp` and `storage/app/backup-temp/uploads`, once they are 6 hours old. Runs even while backups are off. |

- **Not in the backup:** the code (it's in git) and `.env`. Keep `.env` in your password manager, because a restore needs it.
- **Retention:**
  - **Database archives (`pawpawcare/`):** every backup for 7 days, one a day up to day 30, one a week up to about day 86, then nothing. The privacy policy promises that deleted accounts are gone from backups within 90 days, and `BackupsTest` fails if the settings exceed that.
    - `backup:clean` never deletes the newest backup. If backups stopped for months, the last one would stay.
    - So the bucket also has an R2 lifecycle rule that deletes `pawpawcare/` objects over 88 days old, whatever the app does (`docs/r2/backups-lifecycle.json`), and a 6-day object lock on `pawpawcare/` (`docs/r2/backups-lock.json`).
  - **Incremental upload copies (`uploads-backup/` & `uploads-backup-deleted/`):** active uploads stay in `uploads-backup/` as long as they remain live (the `pawpawcare/` 88-day lifecycle rule does not apply to `uploads-backup/`, while `docs/r2/backups-lock.json` applies an **87-day** object lock to objects in `uploads-backup/` so a compromised host cannot delete recent copies while still letting 88-day tombstone purges proceed — re-run `cf r2 buckets locks update pawpawcare-backups --rules @docs/r2/backups-lock.json` on existing buckets; note that copies older than 87 days become deletable by the backups key unless also replicated with a separate credential). Once an upload disappears from its live R2 bucket, a tombstone is written to `uploads-backup-deleted/<disk>/<key>.json`; the encrypted copy stays restorable for **88 days** (`UploadsBackup::RETENTION_DAYS`, checked <= 90 in `BackupsTest`), after which both the `.enc` copy and tombstone are permanently deleted. If a file is restored back to live R2 before day 88, its tombstone is cleared.
  - Both `backup:clean` and `uploads:backup --prune-only` run even if `BACKUP_ARCHIVE_PASSWORD` goes missing; they only need the destination bucket keys. Expired tombstones keep purging even if uploads are switched off R2.
- **Alerts:** there is no email. Each of these problems logs an error, which the `sentry` log channel turns into a Sentry issue:
  - a failed run, failed cleanup, or unhealthy backups;
  - upload sync errors (`Backup is missing uploads`) or malformed tombstones;
  - backups not being configured (logged every night at 03:15 until they are).

  Both `backup:run` and `uploads:backup` have Sentry cron monitors, so a night with no run at all raises an alert.
- **Never half-configured or unencrypted:** spatie writes a *plain* zip when the password is empty or the server's zip extension has no AES support.
  - `Backups::assertEncryptable()` runs before every `backup:run` (manual ones too), checking `BACKUP_ARCHIVE_PASSWORD` (at least 24 characters), AES-256 zip support (`ext-zip`), an allowed destination (`backups` or `backups-local`), and upload/backup key+bucket separation.
  - `Backups::assertUploadsEncryptable()` runs before every `uploads:backup` and encrypted `uploads:restore`, checking `BACKUP_ARCHIVE_PASSWORD`, libsodium secretstream support (`ext-sodium`), and the same destination/separation guards — so missing `ext-sodium` alerts Sentry without pausing nightly database backups.
  - The scheduler also skips the run and logs which settings are missing.
- **Destinations:** only `backups` and `backups-local` are allowed.
  - `public` is served on the web, and `local` is itself a backup source.
  - `backups-local` (`storage/app/backups-local`) is for testing and restore drills only. Delete its contents afterwards.
- **How R2 uploads are encrypted and stored:**
  - Each live object is stored once at `uploads-backup/<disk>/<key>.enc` (for example `uploads-backup/r2-documents/documents/<40chars>.pdf.enc`). Re-runs compare each stored copy against `UploadCipher::expectedCiphertextSize()` and skip matching objects without downloading them again. Existing copies are **never overwritten automatically** (upload keys are immutable, so a size mismatch may mean a compromised uploads key overwrote the live object — the good backup is preserved and an error alerts Sentry). Unattached photos on `r2-media` (abandoned `POST /uploads` picks waiting for `uploads:prune`) are skipped until referenced by a record.
  - **Encryption (`UploadCipher`):** streaming libsodium XChaCha20-Poly1305 secretstream in 64 KiB chunks. Each file gets a fresh 32-byte random salt; the 32-byte stream key is derived with HKDF-SHA256 from `BACKUP_ARCHIVE_PASSWORD`, the salt, and context `pawpawcare-upload-backup-v1|<disk>/<key>`. That same context is passed as Associated Data (AAD) on every chunk, so ciphertext objects cannot be swapped across keys or buckets. Framing is `[8-byte magic PPCU1\0\0\0][32-byte salt][24-byte header]` followed by `[4-byte big-endian length][ciphertext chunk]` frames, verified fail-closed on decrypt (including `TAG_FINAL` and zero trailing bytes). Because objects are encrypted once and never re-encrypted in place, keep any previous `BACKUP_ARCHIVE_PASSWORD` in your password manager if you ever rotate it.
  - **No plaintext on disk during backup:** the R2 disks set `stream_reads => true` so Guzzle streams directly off the socket without spilling >2 MB objects to system `/tmp`. `uploads:backup` streams from R2 directly into the cipher, writes only ciphertext to a private `0600` temp file under `storage/app/backup-temp/uploads` (separate from spatie's `temp/` folder), verifies the read byte count against R2's reported size before uploading, streams the ciphertext to the backups disk, verifies the uploaded ciphertext size, and unlinks the temp file immediately.
  - **Two-token split:** live uploads are read with the uploads R2 key; encrypted copies and tombstones are written and purged with the backups R2 key. Neither key can touch the other's bucket, and `uploads:backup` never decrypts anything.
  - **Priority, safety alerts, and partial failures:** `r2-documents` (medical records) is processed before `r2-media`. If a bucket cannot be listed, an error is logged (`Backup is missing uploads`), the command exits non-zero, **no live files are tombstoned** for that bucket (so a transient R2 outage never deletes backups), previously expired tombstones are still purged, and the other bucket still runs. If a single file fails (read error, truncated download, or size mismatch), it is logged without storing a corrupt `.enc` and the remaining files still back up. A file deleted by its owner mid-run is skipped quietly. If one run tombstones at least 10 files and ≥ 50% of a disk's backed-up copies, or if `uploads-backup/` grows past `BACKUP_UPLOADS_ALERT_MB` (default 4000 MB — well inside R2's 10 GB free tier), an error alerts Sentry without dropping any files.
  - **Safe keys only:** only file names the app itself writes are copied (40 random characters plus a short extension, including older extensions such as `.bmp`). Anything else is skipped with a warning.
  - **Per-account document quota:** `DOCUMENTS_MAX_MB_PER_ACCOUNT` (50 MB) and `DOCUMENTS_MAX_PER_ACCOUNT` (300 files) across every pet an account owns bound how much vault storage any single account can claim.
- **Logs:** spatie's step-by-step log, with stack traces, goes to the host's `single` log file (`BACKUP_LOG_CHANNEL`). Only the short error messages above reach Sentry.
- **During a run:** the plain SQL dump (during `backup:run`) sits in `storage/app/backup-temp/temp`, and temporary encrypted/decrypted upload files (during `uploads:backup` / `uploads:restore`) sit in `storage/app/backup-temp/uploads`, both outside the web root with `0700`/`0600` permissions.
  - Everything there is deleted when the run ends, even after a PHP fatal error.
  - **If the process is killed outright:** `backup:sweep-temp` deletes the leftovers at 12:00 once they're 6 hours old. It runs even while backups are switched off.
  - Run locks expire after 2 hours, so a killed run can't block the next night.

## One-time setup

1. **Turn on R2** (owner, in the dashboard). Go to dash.cloudflare.com → R2 Object Storage → turn it on. The free tier is 10 GB, but Cloudflare still asks for a payment method. This is the only step the `cf` CLI can't do; until it's done, the API answers `10042 Please enable R2 through the Cloudflare Dashboard`.
2. **Create and lock down the bucket** with the `cf` CLI, run from the repo root. Use an Eastern North America hint so the backups sit in a different region from the Phoenix server:
   ```sh
   cf r2 buckets create --name pawpawcare-backups --location-hint enam
   # Hard 88-day expiry on pawpawcare/ archives (privacy promise backstop) + clean up stalled multipart uploads.
   # uploads-backup/ is intentionally excluded so active upload copies live past 88 days; tombstones expire via uploads:backup --prune-only.
   cf r2 buckets lifecycle update pawpawcare-backups --rules @docs/r2/backups-lifecycle.json
   # Database archives under pawpawcare/ are locked for 6 days; upload copies under
   # uploads-backup/ are locked for 87 days (87 < 88-day tombstone purge, so normal
   # retention cleanup never hits a lock while recent uploads stay immutable).
   cf r2 buckets locks update pawpawcare-backups --rules @docs/r2/backups-lock.json
   # Check: no public r2.dev URL and no custom domain.
   cf r2 buckets domains managed list --bucket-name pawpawcare-backups
   cf r2 buckets domains custom list --bucket-name pawpawcare-backups
   cf r2 buckets lifecycle get pawpawcare-backups && cf r2 buckets locks get pawpawcare-backups
   ```
3. **Create the access keys** (owner). R2 → Manage API tokens → Create API token:
   - Permission: **Object Read & Write**.
   - Scope: **only `pawpawcare-backups`**.
   - TTL: forever.

   Cloudflare shows the Access Key ID, the Secret Access Key and the endpoint (`https://<account-id>.r2.cloudflarestorage.com`) once. Paste them straight into the server `.env` (step 5), never into a chat or a commit.
4. **Make the archive password** and keep a copy **outside the server**, in a password manager. Without it neither the database zips nor the encrypted upload copies can be opened.
   ```sh
   openssl rand -base64 33
   ```
5. **Fill in the server `.env`**, then run `php artisan config:cache`:
   ```
   BACKUP_DISK=backups
   BACKUP_ARCHIVE_PASSWORD=...
   BACKUP_R2_BUCKET=pawpawcare-backups
   BACKUP_R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
   BACKUP_R2_ACCESS_KEY_ID=...
   BACKUP_R2_SECRET_ACCESS_KEY=...
   ```
   If `which mysqldump` finds nothing in the cPanel terminal, also set `DB_DUMP_BINARY_PATH` to the folder that contains it.

   Check that the PHP the cron uses has both AES zip and libsodium secretstream support. Both must print `bool(true)`:
   ```sh
   php -r "var_dump(defined('ZipArchive::EM_AES_256'), function_exists('sodium_crypto_secretstream_xchacha20poly1305_init_push'));"
   ```
   Then make the scratch folder private to your user:
   ```sh
   mkdir -p storage/app/backup-temp && chmod 700 storage/app/backup-temp
   ```
6. **Run a first backup by hand** in the cPanel terminal:
   ```sh
   php artisan backup:run && php artisan backup:list
   php artisan uploads:backup
   ```
   If it says "Refusing to back up: missing or invalid …", the message names the setting to fix.
   `backup:run` builds the database zip in `storage/app/backup-temp` before uploading it; `uploads:backup` only buffers one encrypted upload at a time.

## Restoring

1. **Find and download a database backup.** Use the R2 dashboard (bucket → `pawpawcare/` → download), or the `cf` CLI:
   ```sh
   cf r2 objects list --bucket-name pawpawcare-backups --prefix pawpawcare/
   cf r2 objects get "pawpawcare/<date>.zip" --bucket-name pawpawcare-backups > backup.zip
   ```
2. **Decrypt it** with 7-Zip, using `BACKUP_ARCHIVE_PASSWORD`. The plain `unzip` command can't open AES-encrypted zips.
   ```sh
   7z x backup.zip
   ```
   Inside are `db-dumps/mysql-<database>.sql`, `private/`, and `public/` (plus `r2-media/` and `r2-documents/` on legacy pre-migration archives).
3. **Load the database** into an empty database (create a new one, don't overwrite the live one until you've checked the copy):
   ```sh
   mysql -u <user> -p <database> < db-dumps/mysql-<database>.sql
   ```
4. **Restore the files.**
   - **R2 uploads (incremental encrypted backups — default):** from `~/pawpawcare/backend`, with both the backups key and uploads key configured in `.env`:
     ```sh
     php artisan uploads:restore --dry-run
     php artisan uploads:restore
     ```
     This reads encrypted `.enc` objects directly from `uploads-backup/` on the configured backups disk (`BACKUP_DISK`), decrypts each missing file with `BACKUP_ARCHIVE_PASSWORD` (verifying magic header, `<disk>/<key>` AAD, final tag, and zero trailing bytes), uploads it to the live R2 bucket, and verifies the stored size.
     - **What it restores:** only files a record in the **current** database points at. Restore the database first if you're restoring both, so photos users deleted since the backup don't become public again.
     - **Never overwrites:** a file still on R2 is left as it is, so it's safe against the live buckets.
     - **Safety checks:** unsafe file names are skipped. With `--include-unreferenced`, files a browser would run (`.html`, `.svg`, `.js`, `.xml`) are still skipped so active content can never land on the public media domain.
     - **Corrupt ciphertext or bad copies:** if decryption fails (wrong password, tampered bytes, swapped key), nothing is written to R2 and the command fails. If a restored copy's size on R2 doesn't match, it is deleted again and the command fails so re-running retries it.
     - `--include-unreferenced` also restores files nothing points at (including tombstoned files still within their 88-day window). `uploads:prune` deletes unreferenced files again within about two days.
   - **Legacy unzipped archive (pre-migration zips from the 88-day transition):** if restoring uploads from an older zip that still contains `r2-media/` and `r2-documents/`, extract those folders outside the web root (e.g. `~/restore/`) and pass the folder path:
     ```sh
     php artisan uploads:restore ~/restore --dry-run
     php artisan uploads:restore ~/restore
     rm -rf ~/restore
     ```
   - **After restoring an older database,** re-apply the account deletions and purges made since that backup.
   - **Local files from before the move:** copy `private/` and `public/` into `backend/storage/app/`, then run `php artisan storage:link` if `public/storage` is missing.
5. **Point the app at it.** Update the `.env` database settings, then run `php artisan config:cache`.

## Monthly restore drill

A backup nobody has restored is a hope, not a backup. Once a month:

1. Download the newest database archive under `pawpawcare/` and decrypt it (steps 1–2 above). This proves `BACKUP_ARCHIVE_PASSWORD` opens the database zips.
2. Load it into a throwaway local MariaDB:
   ```sh
   docker run -d --rm --name drill -e MARIADB_ROOT_PASSWORD=root -e MARIADB_DATABASE=drill -p 3307:3306 mariadb:11
   # once it's up:
   docker exec -i drill mariadb -uroot -proot drill < db-dumps/mysql-<database>.sql
   docker exec drill mariadb -uroot -proot drill -e "select count(*) from users; select count(*) from pets; select count(*) from documents;"
   ```
3. Verify the incremental upload backups:
   - Run `php artisan uploads:restore --dry-run` on the server (or against a local copy with `BACKUP_DISK=backups-local`) and confirm the counts match live R2 (`0` missing if live buckets are healthy; `already on R2` matches referenced uploads).
   - Download one `.enc` file from `uploads-backup/r2-documents/` and one from `uploads-backup/r2-media/` and decrypt them locally via `UploadCipher::decryptStream()` (or restore into a throwaway `backups-local` / test bucket) to prove the encrypted upload copies open cleanly with `BACKUP_ARCHIVE_PASSWORD`.
4. Run `docker rm -f drill` and delete every downloaded and decrypted file. They are real medical records. If you tested with `BACKUP_DISK=backups-local`, also empty `storage/app/backups-local` and set `BACKUP_DISK=backups` again.
