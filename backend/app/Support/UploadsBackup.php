<?php

namespace App\Support;

use Illuminate\Filesystem\FilesystemAdapter as Filesystem;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use League\Flysystem\StorageAttributes;
use League\Flysystem\UnableToReadFile;
use RuntimeException;
use Throwable;

/**
 * Incremental encrypted backups of the R2 upload buckets (docs/backups.md).
 *
 * Each live object in `r2-documents` and `r2-media` is encrypted once with
 * libsodium XChaCha20-Poly1305 secretstream (UploadCipher) and stored under
 * `uploads-backup/<disk>/<key>.enc` on the configured backups disk. Read with
 * the uploads key, written and purged with the backups key: neither key ever
 * needs access to the other's bucket, and the copy path never decrypts.
 *
 * Deletion tombstones live under `uploads-backup-deleted/<disk>/<key>.json`.
 * Once an object disappears from its live bucket it is tombstoned while its
 * encrypted copy stays restorable for RETENTION_DAYS (88, inside the 90-day
 * privacy promise), then both the `.enc` copy and tombstone are deleted.
 */
class UploadsBackup
{
    /** Remote upload disk => the folder its objects live under (Uploads::randomPath). */
    public const DIRS = ['r2-media' => 'uploads', 'r2-documents' => 'documents'];

    /** Days a deleted upload's encrypted copy stays restorable before permanent purge (must stay <= 90). */
    public const RETENTION_DAYS = 88;

    /** Prefix in the backups bucket holding encrypted upload copies. */
    public const BACKUP_PREFIX = 'uploads-backup';

    /** Prefix in the backups bucket holding deletion tombstones. */
    public const TOMBSTONE_PREFIX = 'uploads-backup-deleted';

    /**
     * What the app writes there: 40 random characters and a short extension
     * (Uploads::MANAGED_PATH; older uploads kept their original one, e.g.
     * .bmp). Nothing can climb out of the temp or restore folder.
     */
    private const KEY_PATTERNS = [
        'r2-media' => '#^uploads/[A-Za-z0-9]{40}\.[A-Za-z0-9]{2,5}$#D',
        'r2-documents' => '#^documents/[A-Za-z0-9]{40}\.[A-Za-z0-9]{2,5}$#D',
    ];

    /** Medical records first: they matter most if a run hits an error partway through. */
    private const PRIORITY = ['r2-documents', 'r2-media'];

    /** Minimum tombstones (and share) in a single run that triggers a mass-deletion alert. */
    private const MASS_TOMBSTONE_MIN_COUNT = 10;

    private const MASS_TOMBSTONE_MIN_SHARE = 0.5;

    /**
     * Copy any new R2 uploads (stream-encrypted, never writing plaintext to disk),
     * reconcile deletion tombstones, and purge copies past RETENTION_DAYS.
     *
     * @return array{ok: bool, copied: int, skipped: int, tombstoned: int, cleared_tombstones: int, purged: int, errors: int}
     */
    public static function sync(): array
    {
        Backups::assertUploadsEncryptable();

        return self::reconcile(copyNew: true);
    }

    /**
     * Reconcile deletion tombstones and purge copies past RETENTION_DAYS without
     * needing BACKUP_ARCHIVE_PASSWORD (mirrors `backup:clean`, so the 90-day
     * deletion promise keeps holding even if the password goes missing).
     *
     * @return array{ok: bool, copied: int, skipped: int, tombstoned: int, cleared_tombstones: int, purged: int, errors: int}
     */
    public static function prune(): array
    {
        if (! Backups::destinationReady()) {
            throw new RuntimeException(
                'Refusing to prune upload backups: missing or invalid '.implode(', ', Backups::destinationMissing()),
            );
        }

        return self::reconcile(copyNew: false);
    }

    /** @return list<string> the configured upload disks that live on R2. */
    public static function remoteDisks(): array
    {
        $disks = array_unique([Uploads::publicDiskName(), Uploads::privateDiskName()]);

        return array_values(array_filter($disks, fn (string $name) => isset(self::DIRS[$name])));
    }

    public static function isSafeKey(string $disk, string $key): bool
    {
        return isset(self::KEY_PATTERNS[$disk]) && preg_match(self::KEY_PATTERNS[$disk], $key) === 1;
    }

    public static function backupKey(string $disk, string $key): string
    {
        return self::BACKUP_PREFIX."/{$disk}/{$key}.enc";
    }

    public static function tombstoneKey(string $disk, string $key): string
    {
        return self::TOMBSTONE_PREFIX."/{$disk}/{$key}.json";
    }

    /** spatie's working folder (same default as its service provider), swept by `backup:sweep-temp`. */
    public static function stagingRoot(): string
    {
        $base = trim((string) config('backup.backup.temporary_directory'));

        return rtrim($base !== '' ? $base : storage_path('app/backup-temp'), '/\\').DIRECTORY_SEPARATOR.'temp';
    }

    /**
     * Sibling working folder for `uploads:backup` and `uploads:restore` so
     * spatie's `backup:run` cleanup of `stagingRoot()` can never delete files
     * out from under an overlapping upload backup or manual restore.
     */
    public static function tempRoot(): string
    {
        $base = trim((string) config('backup.backup.temporary_directory'));

        return rtrim($base !== '' ? $base : storage_path('app/backup-temp'), '/\\').DIRECTORY_SEPARATOR.'uploads';
    }

    /**
     * Create a private 0700 working directory under tempRoot() and register
     * a shutdown cleanup so a PHP fatal error never leaves temp files behind.
     */
    public static function makeTempDir(string $purpose): string
    {
        $root = self::tempRoot();
        $dir = $root.DIRECTORY_SEPARATOR.$purpose.'-'.bin2hex(random_bytes(8));
        File::makeDirectory($dir, 0700, true);
        @chmod($root, 0700);
        @chmod($dir, 0700);

        register_shutdown_function(static function () use ($dir): void {
            if (is_dir($dir)) {
                File::deleteDirectory($dir);
            }
        });

        return $dir;
    }

    /**
     * Remove a private working directory created by makeTempDir() and prune
     * tempRoot() if nothing else is inside it.
     */
    public static function removeTempDir(string $dir): void
    {
        if (is_dir($dir)) {
            File::deleteDirectory($dir);
        }
        $root = self::tempRoot();
        if (is_dir($root) && @scandir($root) === ['.', '..']) {
            @rmdir($root);
        }
    }

    /**
     * @return array{ok: bool, copied: int, skipped: int, tombstoned: int, cleared_tombstones: int, purged: int, errors: int}
     */
    private static function reconcile(bool $copyNew): array
    {
        $stats = [
            'ok' => true,
            'copied' => 0,
            'skipped' => 0,
            'tombstoned' => 0,
            'cleared_tombstones' => 0,
            'purged' => 0,
            'errors' => 0,
        ];

        $activeDisks = self::remoteDisks();
        $backupDisk = Storage::disk(Backups::disk());
        $password = $copyNew ? trim((string) config('backup.backup.password')) : '';
        $cutoff = now()->subDays(self::RETENTION_DAYS)->getTimestamp();
        $tempDir = ($copyNew && $activeDisks !== []) ? self::makeTempDir('uploads-enc') : null;
        $totalBackupBytes = 0;

        try {
            // Walk every known upload disk (r2-documents first), even if uploads
            // were switched off R2: expired tombstones still purge so the 88-day
            // privacy promise never stalls silently.
            foreach (self::PRIORITY as $name) {
                $isActive = in_array($name, $activeDisks, true);

                try {
                    $existingBackups = self::listBackupObjects($backupDisk, $name);
                    $tombstones = self::listTombstones($backupDisk, $name);
                } catch (Throwable $e) {
                    Log::error('Backup is missing uploads', ['disk' => $name, 'error' => $e->getMessage()]);
                    $stats['ok'] = false;
                    $stats['errors']++;

                    continue;
                }

                if (! $isActive) {
                    if ($existingBackups !== []) {
                        Log::error('Upload backups exist for an inactive disk', [
                            'disk' => $name,
                            'copies' => count($existingBackups),
                        ]);
                        $stats['ok'] = false;
                        $stats['errors']++;
                    }
                    $inactiveReferenced = $name === 'r2-documents'
                        ? Uploads::referencedDocumentPaths()
                        : Uploads::referencedPublicPaths();
                    self::purgeExpiredTombstones($backupDisk, $name, $existingBackups, $tombstones, $inactiveReferenced, $cutoff, $stats);
                    foreach ($existingBackups as $meta) {
                        $totalBackupBytes += $meta['size'];
                    }

                    continue;
                }

                $live = null;
                try {
                    $live = self::listObjects(Storage::disk($name), $name);
                } catch (Throwable $e) {
                    Log::error('Backup is missing uploads', ['disk' => $name, 'error' => $e->getMessage()]);
                    $stats['ok'] = false;
                    $stats['errors']++;
                }

                $referenced = $name === 'r2-documents'
                    ? Uploads::referencedDocumentPaths()
                    : Uploads::referencedPublicPaths();

                if ($live !== null) {
                    $referencedMedia = ($copyNew && $name === 'r2-media') ? $referenced : null;

                    if ($copyNew && $tempDir !== null) {
                        $sourceDisk = Storage::disk($name);
                        foreach ($live as $key => [$size]) {
                            // Never back up unattached media (abandoned POST /uploads
                            // picks waiting for uploads:prune): prevents an abuser from
                            // flooding uploads-backup/ with unreferenced photos kept
                            // for 88 days. Already-backed-up copies stay untouched until
                            // the live object is deleted.
                            if ($referencedMedia !== null && ! isset($referencedMedia[$key]) && ! isset($existingBackups[$key])) {
                                $stats['skipped']++;

                                continue;
                            }

                            $expectedEncSize = UploadCipher::expectedCiphertextSize($size);
                            if (isset($existingBackups[$key])) {
                                if ($existingBackups[$key]['size'] !== $expectedEncSize) {
                                    // Never overwrite an existing backup automatically: upload keys are
                                    // immutable, so a size mismatch may mean a compromised uploads key
                                    // clobbered the live object. Preserve the backup and alert Sentry.
                                    Log::error('Upload backup size mismatch with live file', [
                                        'disk' => $name,
                                        'key' => $key,
                                        'backup_bytes' => $existingBackups[$key]['size'],
                                        'expected_bytes' => $expectedEncSize,
                                    ]);
                                    $stats['ok'] = false;
                                    $stats['errors']++;
                                } else {
                                    $stats['skipped']++;
                                }

                                continue;
                            }
                            try {
                                $encSize = self::backupOne($sourceDisk, $backupDisk, $name, $key, $size, $password, $tempDir);
                                if ($encSize !== null) {
                                    $existingBackups[$key] = [
                                        'path' => self::backupKey($name, $key),
                                        'size' => $encSize,
                                    ];
                                    $stats['copied']++;
                                }
                            } catch (Throwable $e) {
                                Log::error('Backup is missing uploads', [
                                    'disk' => $name,
                                    'key' => $key,
                                    'error' => $e->getMessage(),
                                ]);
                                $stats['ok'] = false;
                                $stats['errors']++;
                            }
                        }
                    }

                    // Clear stale tombstones ONLY when a database record references
                    // the live file: prevents `uploads:restore --include-unreferenced`
                    // from resetting a deleted file's 88-day retention clock.
                    foreach (array_keys($live) as $key) {
                        if (! isset($tombstones[$key]) || ! isset($referenced[$key])) {
                            continue;
                        }
                        try {
                            $backupDisk->delete($tombstones[$key]['path']);
                            unset($tombstones[$key]);
                            $stats['cleared_tombstones']++;
                        } catch (Throwable $e) {
                            Log::error('Backup is missing uploads', [
                                'disk' => $name,
                                'key' => $key,
                                'error' => $e->getMessage(),
                            ]);
                            $stats['ok'] = false;
                            $stats['errors']++;
                        }
                    }

                    // Mark tombstones for backed-up objects no longer present in the live bucket,
                    // unless a database record still points at the file (e.g. a compromised
                    // uploads key quietly deleting live files — preserve the backup and alert).
                    $existingCount = count($existingBackups);
                    $diskTombstoned = 0;
                    foreach (array_keys($existingBackups) as $key) {
                        if (isset($live[$key])) {
                            continue;
                        }
                        if (isset($referenced[$key])) {
                            Log::error('Referenced upload is missing from live bucket', [
                                'disk' => $name,
                                'key' => $key,
                            ]);
                            $stats['ok'] = false;
                            $stats['errors']++;

                            continue;
                        }
                        if (isset($tombstones[$key])) {
                            continue;
                        }
                        $tombstonePath = self::tombstoneKey($name, $key);
                        try {
                            $now = now();
                            $payload = json_encode([
                                'deleted_at' => $now->toIso8601String(),
                                'timestamp' => $now->getTimestamp(),
                            ], JSON_THROW_ON_ERROR);
                            $backupDisk->put($tombstonePath, $payload);
                            $tombstones[$key] = [
                                'path' => $tombstonePath,
                                'last_modified' => $now->getTimestamp(),
                            ];
                            $stats['tombstoned']++;
                            $diskTombstoned++;
                        } catch (Throwable $e) {
                            Log::error('Backup is missing uploads', [
                                'disk' => $name,
                                'key' => $key,
                                'error' => $e->getMessage(),
                            ]);
                            $stats['ok'] = false;
                            $stats['errors']++;
                        }
                    }

                    if ($existingCount >= self::MASS_TOMBSTONE_MIN_COUNT
                        && $diskTombstoned >= self::MASS_TOMBSTONE_MIN_COUNT
                        && ($diskTombstoned / $existingCount) >= self::MASS_TOMBSTONE_MIN_SHARE) {
                        Log::error('Backup tombstoned a large share of uploads', [
                            'disk' => $name,
                            'tombstoned' => $diskTombstoned,
                            'existing' => $existingCount,
                        ]);
                    }
                }

                // Purge expired tombstones (>= 88 days) and orphan tombstones even when the live bucket failed to list.
                self::purgeExpiredTombstones($backupDisk, $name, $existingBackups, $tombstones, $referenced, $cutoff, $stats);
                foreach ($existingBackups as $meta) {
                    $totalBackupBytes += $meta['size'];
                }
            }

            $alertMb = (int) config('backup.uploads.alert_megabytes', 4000);
            if ($alertMb > 0 && $totalBackupBytes > ($alertMb * 1048576)) {
                Log::error('Upload backups exceeded alert threshold', [
                    'used_mb' => round($totalBackupBytes / 1048576, 1),
                    'alert_mb' => $alertMb,
                ]);
            }
        } finally {
            if ($tempDir !== null) {
                self::removeTempDir($tempDir);
            }
        }

        return $stats;
    }

    /**
     * Stream-read one live upload, encrypt straight to a private 0600 temp file
     * (never writing plaintext to disk), upload the ciphertext stream, and verify
     * the stored ciphertext size. Returns the stored ciphertext size, or null
     * when the file was deleted mid-run.
     */
    private static function backupOne(
        Filesystem $sourceDisk,
        Filesystem $backupDisk,
        string $diskName,
        string $key,
        int $expectedPlaintextSize,
        string $password,
        string $tempDir,
    ): ?int {
        $e = null;
        try {
            $in = $sourceDisk->readStream($key);
        } catch (UnableToReadFile $e) {
            $in = null;
        }
        if (! is_resource($in)) {
            // Deleted since listing (a user removed it mid-run): skip quietly.
            if (! $sourceDisk->fileExists($key)) {
                return null;
            }
            throw $e ?? new RuntimeException("couldn't read {$diskName}:{$key}");
        }

        $tempFile = $tempDir.DIRECTORY_SEPARATOR.bin2hex(random_bytes(16)).'.enc';
        $out = null;
        $encIn = null;

        try {
            $out = fopen($tempFile, 'xb');
            if ($out === false) {
                throw new RuntimeException("couldn't create temp file {$tempFile}");
            }
            @chmod($tempFile, 0600);

            $result = UploadCipher::encryptStream($in, $out, $diskName, $key, $password, $expectedPlaintextSize);

            fclose($in);
            $in = null;
            if (! fclose($out)) {
                $out = null;
                throw new RuntimeException("couldn't flush encrypted temp file for {$diskName}:{$key}");
            }
            $out = null;

            $encSize = $result['ciphertext_bytes'];
            if (@filesize($tempFile) !== $encSize) {
                throw new RuntimeException("encrypted temp file size mismatch for {$diskName}:{$key}");
            }

            $backupPath = self::backupKey($diskName, $key);
            $encIn = fopen($tempFile, 'rb');
            if ($encIn === false) {
                throw new RuntimeException("couldn't re-open encrypted temp file for {$diskName}:{$key}");
            }
            $backupDisk->writeStream($backupPath, $encIn);
            fclose($encIn);
            $encIn = null;

            $storedSize = $backupDisk->size($backupPath);
            if ($storedSize !== $encSize) {
                try {
                    $backupDisk->delete($backupPath);
                } catch (Throwable) {
                    // Best effort cleanup (may be blocked by an object lock);
                    // expectedCiphertextSize() also catches it on the next run.
                }
                throw new RuntimeException("{$diskName}:{$key}: encrypted size on backup disk was {$storedSize}, expected {$encSize}");
            }

            return $storedSize;
        } finally {
            if (is_resource($in)) {
                fclose($in);
            }
            if (is_resource($out)) {
                fclose($out);
            }
            if (is_resource($encIn)) {
                fclose($encIn);
            }
            if (is_file($tempFile)) {
                @unlink($tempFile);
            }
        }
    }

    /**
     * @param  array<string, array{path: string, size: int}>  $existingBackups  key => backup meta
     * @param  array<string, array{path: string, last_modified: int}>  $tombstones  key => meta
     * @param  array<string, mixed>  $referenced  keys still referenced by a DB record
     * @param  array{ok: bool, copied: int, skipped: int, tombstoned: int, cleared_tombstones: int, purged: int, errors: int}  $stats
     */
    private static function purgeExpiredTombstones(
        Filesystem $backupDisk,
        string $diskName,
        array &$existingBackups,
        array $tombstones,
        array $referenced,
        int $cutoff,
        array &$stats,
    ): void {
        foreach ($tombstones as $key => $meta) {
            $tombstonePath = $meta['path'];

            if (isset($referenced[$key])) {
                // Never purge a backup copy that a database record still points at.
                continue;
            }

            if (! isset($existingBackups[$key])) {
                // Orphan tombstone with no `.enc` left: remove it cleanly.
                try {
                    $backupDisk->delete($tombstonePath);
                    $stats['purged']++;
                } catch (Throwable $e) {
                    Log::error('Backup is missing uploads', [
                        'disk' => $diskName,
                        'key' => $key,
                        'error' => $e->getMessage(),
                    ]);
                    $stats['ok'] = false;
                    $stats['errors']++;
                }

                continue;
            }

            $timestamp = null;
            $readFailed = false;
            try {
                $raw = $backupDisk->get($tombstonePath);
                $decoded = is_string($raw) ? json_decode($raw, true) : null;
                if (is_array($decoded) && isset($decoded['timestamp']) && is_int($decoded['timestamp'])) {
                    $timestamp = $decoded['timestamp'];
                }
            } catch (Throwable $e) {
                $readFailed = true;
                Log::error('Backup tombstone could not be read', [
                    'disk' => $diskName,
                    'key' => $key,
                    'path' => $tombstonePath,
                    'error' => $e->getMessage(),
                ]);
                $stats['ok'] = false;
                $stats['errors']++;
            }

            if ($timestamp === null) {
                if (! $readFailed) {
                    Log::error('Backup tombstone is malformed', [
                        'disk' => $diskName,
                        'key' => $key,
                        'path' => $tombstonePath,
                    ]);
                    $stats['ok'] = false;
                    $stats['errors']++;
                }

                // Fall back to the tombstone's lastModified so unreadable or malformed JSON can never breach the 90-day privacy limit.
                $lastMod = $meta['last_modified'];
                if ($lastMod <= 0) {
                    try {
                        $lastMod = (int) $backupDisk->lastModified($tombstonePath);
                    } catch (Throwable) {
                        $lastMod = 0;
                    }
                }
                if ($lastMod <= 0 || $lastMod > $cutoff) {
                    continue;
                }
            } elseif ($timestamp > $cutoff) {
                continue;
            }

            try {
                // Delete the encrypted copy FIRST so a partial failure leaves the tombstone in place for retry.
                $backupDisk->delete($existingBackups[$key]['path']);
                $backupDisk->delete($tombstonePath);
                unset($existingBackups[$key]);
                $stats['purged']++;
            } catch (Throwable $e) {
                Log::error('Backup is missing uploads', [
                    'disk' => $diskName,
                    'key' => $key,
                    'error' => $e->getMessage(),
                ]);
                $stats['ok'] = false;
                $stats['errors']++;
            }
        }
    }

    /** @return array<string, array{0: int, 1: int}> the live disk's safe keys => [size, last modified] */
    private static function listObjects(Filesystem $disk, string $name): array
    {
        $objects = [];
        foreach ($disk->listContents(self::DIRS[$name], true) as $item) {
            /** @var StorageAttributes $item */
            if (! $item->isFile()) {
                continue;
            }
            if (! self::isSafeKey($name, $item->path())) {
                Log::warning('Backup skipped an unexpected upload key', ['disk' => $name, 'key' => $item->path()]);

                continue;
            }
            $objects[$item->path()] = [
                $item->fileSize() ?? $disk->size($item->path()),
                (int) $item->lastModified(),
            ];
        }

        return $objects;
    }

    /** @return array<string, array{path: string, size: int}> safe live key => backup object meta */
    private static function listBackupObjects(Filesystem $backupDisk, string $diskName): array
    {
        $prefix = self::BACKUP_PREFIX."/{$diskName}/";
        $objects = [];
        foreach ($backupDisk->listContents(self::BACKUP_PREFIX."/{$diskName}", true) as $item) {
            /** @var StorageAttributes $item */
            if (! $item->isFile()) {
                continue;
            }
            $path = $item->path();
            if (! str_starts_with($path, $prefix) || ! str_ends_with($path, '.enc')) {
                continue;
            }
            $key = substr($path, strlen($prefix), -4);
            if (! self::isSafeKey($diskName, $key)) {
                continue;
            }
            $objects[$key] = [
                'path' => $path,
                'size' => (int) ($item->fileSize() ?? $backupDisk->size($path)),
            ];
        }

        return $objects;
    }

    /** @return array<string, array{path: string, last_modified: int}> safe live key => tombstone meta */
    private static function listTombstones(Filesystem $backupDisk, string $diskName): array
    {
        $prefix = self::TOMBSTONE_PREFIX."/{$diskName}/";
        $tombstones = [];
        foreach ($backupDisk->listContents(self::TOMBSTONE_PREFIX."/{$diskName}", true) as $item) {
            /** @var StorageAttributes $item */
            if (! $item->isFile()) {
                continue;
            }
            $path = $item->path();
            if (! str_starts_with($path, $prefix) || ! str_ends_with($path, '.json')) {
                continue;
            }
            $key = substr($path, strlen($prefix), -5);
            if (! self::isSafeKey($diskName, $key)) {
                continue;
            }
            $tombstones[$key] = [
                'path' => $path,
                'last_modified' => (int) ($item->lastModified() ?? 0),
            ];
        }

        return $tombstones;
    }
}
