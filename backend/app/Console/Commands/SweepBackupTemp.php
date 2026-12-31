<?php

namespace App\Console\Commands;

use App\Support\UploadsBackup;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Deletes the backup staging folder a killed run left behind: the plain SQL
 * dump or any temporary encrypted/decrypted upload files. spatie only empties
 * it when the next backup starts, and backups can stay off for a long time (not
 * configured, a stuck lock), so this runs daily whatever their state.
 */
class SweepBackupTemp extends Command
{
    protected $signature = 'backup:sweep-temp {--hours=6 : Only delete a folder untouched for this long}';

    protected $description = 'Delete unencrypted leftovers of a backup run that was killed.';

    public function handle(): int
    {
        $cutoff = now()->subHours((int) $this->option('hours'))->getTimestamp();
        $firstError = null;

        // Sweep each root independently so an unreadable spatie temp/ folder
        // never prevents sweeping decrypted leftovers under uploads/.
        foreach ([UploadsBackup::stagingRoot(), UploadsBackup::tempRoot()] as $root) {
            try {
                $this->sweep($root, $cutoff);
            } catch (Throwable $e) {
                $firstError ??= $e;
            }
        }

        if ($firstError !== null) {
            throw $firstError;
        }

        return self::SUCCESS;
    }

    private function sweep(string $root, int $cutoff): void
    {
        // A run in progress keeps writing into it; only a folder nothing has
        // touched for hours is a leftover. A run that ends meanwhile deletes
        // the folder itself, which is just as good.
        try {
            $newest = filemtime($root);
            foreach (File::allFiles($root, true) as $file) {
                $newest = max($newest, $file->getMTime());
            }
        } catch (Throwable) {
            clearstatcache();
            if (is_dir($root)) {
                throw new \RuntimeException("Couldn't inspect {$root}.");
            }

            return;
        }
        if ($newest > $cutoff) {
            $this->info('A backup may still be running; left alone.');

            return;
        }

        File::deleteDirectory($root);
        Log::warning('Deleted the leftovers of an interrupted backup run', ['path' => $root]);
        $this->info("Deleted {$root}.");
    }
}
