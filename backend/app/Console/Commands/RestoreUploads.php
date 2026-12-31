<?php

namespace App\Console\Commands;

use App\Support\Backups;
use App\Support\UploadCipher;
use App\Support\Uploads;
use App\Support\UploadsBackup;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Storage;
use League\Flysystem\StorageAttributes;
use RuntimeException;
use Throwable;

/**
 * Restores missing R2 upload files from the encrypted incremental backups on
 * the backups disk (default), or from an unzipped legacy archive folder when a
 * path is given (docs/backups.md, "Restoring").
 *
 * Only files a record in the current database points at are restored by default,
 * so photos users deleted since the backup don't become public again; and live
 * objects on R2 are never overwritten.
 */
class RestoreUploads extends Command
{
    protected $signature = 'uploads:restore
        {path? : Optional folder of a legacy unzipped backup; omit to restore encrypted copies from the backups disk}
        {--dry-run : Only list what would be restored}
        {--include-unreferenced : Also restore files no record points at (uploads:prune removes them again)}';

    protected $description = 'Restore missing R2 upload files from encrypted backup copies (or a legacy unzipped archive), never overwriting.';

    /** Extensions a browser would render or run if served from media.pawpawcare.app. */
    private const ACTIVE_CONTENT = '#\.(?:html?|xhtml|svg|xml|js|mjs)$#i';

    public function handle(): int
    {
        $path = $this->argument('path');

        return $path !== null ? $this->restoreFromDirectory((string) $path) : $this->restoreFromBackupDisk();
    }

    private function restoreFromBackupDisk(): int
    {
        try {
            Backups::assertUploadsEncryptable();
            $remote = UploadsBackup::remoteDisks();
        } catch (RuntimeException $e) {
            $this->error($e->getMessage());

            return self::FAILURE;
        }

        if ($remote === []) {
            $this->error("Uploads don't use R2 (r2-media / r2-documents); configure R2 uploads before restoring.");

            return self::FAILURE;
        }

        $dry = (bool) $this->option('dry-run');
        $all = (bool) $this->option('include-unreferenced');
        $backupDisk = Storage::disk(Backups::disk());
        $password = trim((string) config('backup.backup.password'));
        $tempDir = $dry ? null : UploadsBackup::makeTempDir('uploads-dec');

        $restored = $present = $unreferenced = $skipped = $failed = 0;

        try {
            foreach (['r2-documents', 'r2-media'] as $name) {
                $prefix = UploadsBackup::BACKUP_PREFIX."/{$name}/";
                $items = [];
                foreach ($backupDisk->listContents(UploadsBackup::BACKUP_PREFIX."/{$name}", true) as $item) {
                    /** @var StorageAttributes $item */
                    if ($item->isFile()) {
                        $items[] = $item;
                    }
                }
                if ($items === []) {
                    continue;
                }
                if (! in_array($name, $remote, true)) {
                    $this->error("The backup holds {$name}/ but uploads don't use {$name}; copy those files by hand (docs/backups.md).");

                    return self::FAILURE;
                }

                $targetDisk = Storage::disk($name);
                $referenced = $all ? null : $this->referenced($name);

                foreach ($items as $item) {
                    $backupPath = $item->path();
                    if (! str_starts_with($backupPath, $prefix) || ! str_ends_with($backupPath, '.enc')) {
                        $this->warn("Skipped {$backupPath}: not an encrypted upload copy.");
                        $skipped++;

                        continue;
                    }

                    $key = substr($backupPath, strlen($prefix), -4);
                    if (! UploadsBackup::isSafeKey($name, $key)) {
                        $this->warn("Skipped {$name}/{$key}: not a file the app writes.");
                        $skipped++;

                        continue;
                    }
                    if ($referenced !== null && ! isset($referenced[$key])) {
                        $unreferenced++;

                        continue;
                    }
                    // Unreferenced files bypass the record check, so nothing a
                    // browser would run may land on the public media domain.
                    if ($referenced === null && preg_match(self::ACTIVE_CONTENT, $key)) {
                        $this->warn("Skipped {$name}/{$key}: a browser could run it.");
                        $skipped++;

                        continue;
                    }
                    if ($targetDisk->exists($key)) {
                        $present++;

                        continue;
                    }

                    $this->line(($dry ? 'Would restore' : 'Restoring')." {$name}:{$key}");
                    if ($dry) {
                        $restored++;

                        continue;
                    }

                    $tempFile = $tempDir.DIRECTORY_SEPARATOR.bin2hex(random_bytes(16)).'.dec';
                    $encIn = null;
                    $decOut = null;
                    $uploadIn = null;

                    try {
                        $encIn = $backupDisk->readStream($backupPath);
                        if (! is_resource($encIn)) {
                            throw new RuntimeException("couldn't read {$backupPath} from backup disk.");
                        }
                        $decOut = fopen($tempFile, 'xb');
                        if ($decOut === false) {
                            throw new RuntimeException("couldn't create temp file {$tempFile}");
                        }
                        @chmod($tempFile, 0600);

                        $decryptedSize = UploadCipher::decryptStream($encIn, $decOut, $name, $key, $password);

                        fclose($encIn);
                        $encIn = null;
                        if (! fclose($decOut)) {
                            $decOut = null;
                            throw new RuntimeException("couldn't flush decrypted temp file.");
                        }
                        $decOut = null;

                        $uploadIn = fopen($tempFile, 'rb');
                        if ($uploadIn === false) {
                            throw new RuntimeException("couldn't re-open decrypted temp file.");
                        }
                        $targetDisk->writeStream($key, $uploadIn);
                        fclose($uploadIn);
                        $uploadIn = null;
                    } catch (Throwable $e) {
                        $this->error("{$name}:{$key}: {$e->getMessage()}");
                        $failed++;

                        continue;
                    } finally {
                        if (is_resource($encIn)) {
                            fclose($encIn);
                        }
                        if (is_resource($decOut)) {
                            fclose($decOut);
                        }
                        if (is_resource($uploadIn)) {
                            fclose($uploadIn);
                        }
                        if (is_file($tempFile)) {
                            @unlink($tempFile);
                        }
                    }

                    if ($targetDisk->size($key) !== $decryptedSize) {
                        // Remove it, or a rerun would count the bad copy as "already on R2".
                        $targetDisk->delete($key);
                        $this->error("{$name}:{$key}: size on R2 didn't match the backup copy, so it was removed again; re-run to retry.");
                        $failed++;

                        continue;
                    }
                    $restored++;
                }
            }
        } finally {
            if ($tempDir !== null) {
                UploadsBackup::removeTempDir($tempDir);
            }
        }

        $this->info(sprintf(
            '%s %d file(s); %d already on R2 and left alone; %d no record points at%s; %d skipped%s.',
            $dry ? 'Would restore' : 'Restored', $restored, $present, $unreferenced,
            $all ? '' : ' (left out)', $skipped, $failed > 0 ? "; {$failed} failed" : '',
        ));

        return $failed > 0 ? self::FAILURE : self::SUCCESS;
    }

    /** Legacy restore from an unzipped pre-migration archive folder. */
    private function restoreFromDirectory(string $path): int
    {
        $root = realpath($path);
        if ($root === false || ! is_dir($root)) {
            $this->error("Not a folder: {$path}");

            return self::FAILURE;
        }

        try {
            $remote = UploadsBackup::remoteDisks();
        } catch (RuntimeException $e) {
            $this->error($e->getMessage());

            return self::FAILURE;
        }

        $dry = (bool) $this->option('dry-run');
        $all = (bool) $this->option('include-unreferenced');
        $restored = $present = $unreferenced = $skipped = $failed = 0;
        foreach (array_keys(UploadsBackup::DIRS) as $name) {
            $source = $root.DIRECTORY_SEPARATOR.$name;
            if (! is_dir($source)) {
                continue;
            }
            if (is_link($source) || realpath($source) !== $source) {
                $this->error("{$name}/ is a link, not a folder of the backup.");

                return self::FAILURE;
            }
            if (! in_array($name, $remote, true)) {
                $this->error("The backup holds {$name}/ but uploads don't use {$name}; copy those files by hand (docs/backups.md).");

                return self::FAILURE;
            }
            $disk = Storage::disk($name);
            $referenced = $all ? null : $this->referenced($name);

            foreach (File::allFiles($source) as $file) {
                $key = str_replace(DIRECTORY_SEPARATOR, '/', $file->getRelativePathname());
                // Only regular files inside the folder: a symlink could point at .env.
                $real = realpath($file->getPathname());
                if ($file->isLink() || $real === false || ! str_starts_with($real, $source.DIRECTORY_SEPARATOR)
                    || ! UploadsBackup::isSafeKey($name, $key)) {
                    $this->warn("Skipped {$name}/{$key}: not a file the app writes.");
                    $skipped++;

                    continue;
                }
                if ($referenced !== null && ! isset($referenced[$key])) {
                    $unreferenced++;

                    continue;
                }
                // Unreferenced files bypass the record check, so nothing a
                // browser would run may land on the public media domain.
                if ($referenced === null && preg_match(self::ACTIVE_CONTENT, $key)) {
                    $this->warn("Skipped {$name}/{$key}: a browser could run it.");
                    $skipped++;

                    continue;
                }
                if ($disk->exists($key)) {
                    $present++;

                    continue;
                }
                $this->line(($dry ? 'Would restore' : 'Restoring')." {$name}:{$key}");
                if ($dry) {
                    $restored++;

                    continue;
                }

                $stream = fopen($real, 'rb');
                try {
                    $disk->writeStream($key, $stream);
                } finally {
                    if (is_resource($stream)) {
                        fclose($stream);
                    }
                }
                if ($disk->size($key) !== $file->getSize()) {
                    // Remove it, or a rerun would count the bad copy as "already on R2".
                    $disk->delete($key);
                    $this->error("{$name}:{$key}: size on R2 didn't match the backup copy, so it was removed again; re-run to retry.");

                    return self::FAILURE;
                }
                $restored++;
            }
        }

        $this->info(sprintf(
            '%s %d file(s); %d already on R2 and left alone; %d no record points at%s; %d skipped.',
            $dry ? 'Would restore' : 'Restored', $restored, $present, $unreferenced,
            $all ? '' : ' (left out)', $skipped,
        ));

        return self::SUCCESS;
    }

    /** @return array<string, mixed> keys on this disk that the current database points at */
    private function referenced(string $disk): array
    {
        return $disk === 'r2-documents' ? Uploads::referencedDocumentPaths() : Uploads::referencedPublicPaths();
    }
}
