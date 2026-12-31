<?php

namespace App\Console\Commands;

use App\Support\UploadsBackup;
use Illuminate\Console\Command;
use RuntimeException;

/**
 * Incrementally backs up new R2 uploads as individually encrypted files in the
 * backups bucket, marks deleted uploads with tombstones, and purges tombstoned
 * copies once they pass the 88-day retention window (docs/backups.md).
 */
class BackupUploads extends Command
{
    protected $signature = 'uploads:backup
        {--prune-only : Only mark deleted uploads and purge copies past the 88-day retention (no password needed)}';

    protected $description = 'Back up new R2 uploads incrementally (encrypted) and purge deleted copies after 88 days.';

    public function handle(): int
    {
        $pruneOnly = (bool) $this->option('prune-only');

        try {
            $stats = $pruneOnly ? UploadsBackup::prune() : UploadsBackup::sync();
        } catch (RuntimeException $e) {
            $this->error($e->getMessage());

            return self::FAILURE;
        }

        if ($pruneOnly) {
            $this->info(sprintf(
                'Pruned upload backups: %d tombstoned; %d tombstone(s) cleared; %d purged.',
                $stats['tombstoned'],
                $stats['cleared_tombstones'],
                $stats['purged'],
            ));
        } else {
            $this->info(sprintf(
                'Backed up %d new upload(s) (%d already backed up); %d tombstoned; %d tombstone(s) cleared; %d purged.',
                $stats['copied'],
                $stats['skipped'],
                $stats['tombstoned'],
                $stats['cleared_tombstones'],
                $stats['purged'],
            ));
        }

        return $stats['ok'] ? self::SUCCESS : self::FAILURE;
    }
}
