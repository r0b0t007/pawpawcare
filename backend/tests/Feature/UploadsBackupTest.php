<?php

namespace Tests\Feature;

use App\Models\Document;
use App\Models\Pet;
use App\Models\User;
use App\Support\UploadCipher;
use App\Support\UploadsBackup;
use Illuminate\Contracts\Console\Kernel as ConsoleKernel;
use Illuminate\Filesystem\FilesystemAdapter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use League\Flysystem\DirectoryListing;
use League\Flysystem\FileAttributes;
use League\Flysystem\UnableToReadFile;
use Mockery;
use RuntimeException;
use Spatie\Backup\Config\Config as BackupConfig;
use Tests\TestCase;
use ZipArchive;

/** Incremental encrypted R2 upload backups, cipher security, 88-day tombstone retention, temp sweep, and uploads:restore. */
class UploadsBackupTest extends TestCase
{
    use RefreshDatabase;

    private const PASSWORD = 'correct-horse-battery-staple-42';

    private const PHOTO = 'uploads/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCd.jpg';

    private const PHOTO_2 = 'uploads/ZzYyXxWwVvUuTtSsRrQqPpOoNnMmLlKkJjIiHhGg.jpg';

    private const DOC = 'documents/ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210ZyXw.pdf';

    private const DELETED_PHOTO = 'uploads/DeLeTeDdElEtEdDeLeTeDdElEtEdDeLeTeDdElEt.png';

    private string $tmp;

    protected function setUp(): void
    {
        parent::setUp();
        $this->tmp = sys_get_temp_dir().DIRECTORY_SEPARATOR.'pawpaw-uploads-backup-'.uniqid();
        foreach (['public', 'local', 'r2-media', 'r2-documents'] as $disk) {
            Storage::fake($disk);
        }
        config([
            'backup.backup.password' => self::PASSWORD,
            'backup.backup.destination.disks' => ['backups-local'],
            'backup.backup.temporary_directory' => "{$this->tmp}/work",
            'filesystems.disks.backups-local.root' => "{$this->tmp}/dest",
        ]);
        File::ensureDirectoryExists("{$this->tmp}/dest");
    }

    protected function tearDown(): void
    {
        File::deleteDirectory($this->tmp);
        parent::tearDown();
    }

    /** @return \Closure(): list<MessageLogged> the app log records written so far (spatie needs a real logger, so no Log::spy) */
    private function captureLogs(): \Closure
    {
        $records = [];
        Event::listen(MessageLogged::class, function (MessageLogged $e) use (&$records) {
            $records[] = $e;
        });

        return function () use (&$records) {
            return $records;
        };
    }

    /** @return list<MessageLogged> */
    private static function only(array $records, string $message): array
    {
        return array_values(array_filter($records, fn (MessageLogged $r) => $r->message === $message));
    }

    private function onR2(): void
    {
        config([
            'filesystems.uploads.public_disk' => 'r2-media',
            'filesystems.uploads.private_disk' => 'r2-documents',
            'filesystems.disks.r2-media.url' => 'https://media.pawpawcare.app',
        ]);
    }

    /** @return array<string, string> archive entry name => decrypted contents */
    private function runZipBackup(): array
    {
        File::ensureDirectoryExists("{$this->tmp}/src");
        File::put("{$this->tmp}/src/marker.txt", 'local source');
        config([
            'backup.backup.source.files.include' => ["{$this->tmp}/src"],
            'backup.backup.source.files.relative_path' => "{$this->tmp}/src",
            'backup.backup.tries' => 1,
        ]);
        // RefreshDatabase already booted Artisan, whose backup:run captured
        // spatie's Config before these overrides: rebuild both.
        $this->app->forgetInstance(BackupConfig::class);
        $this->app->make(ConsoleKernel::class)->setArtisan(null);

        $this->artisan('backup:run', ['--only-files' => true, '--disable-notifications' => true]);

        $archives = File::allFiles("{$this->tmp}/dest/pawpawcare");
        $this->assertCount(1, $archives);
        $zip = new ZipArchive;
        $this->assertTrue($zip->open($archives[0]->getPathname()));
        $zip->setPassword(self::PASSWORD);
        $entries = [];
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $stat = $zip->statIndex($i);
            if (str_ends_with($stat['name'], '/')) {
                continue;
            }
            $this->assertSame(ZipArchive::EM_AES_256, $stat['encryption_method'], $stat['name']);
            $entries[str_replace('\\', '/', $stat['name'])] = $zip->getFromIndex($i);
        }
        $zip->close();

        return $entries;
    }

    private function encryptBytes(string $plaintext, string $disk, string $key, string $password = self::PASSWORD): string
    {
        $in = fopen('php://memory', 'w+b');
        $out = fopen('php://memory', 'w+b');
        fwrite($in, $plaintext);
        rewind($in);
        UploadCipher::encryptStream($in, $out, $disk, $key, $password, strlen($plaintext));
        rewind($out);
        $ct = (string) stream_get_contents($out);
        fclose($in);
        fclose($out);

        return $ct;
    }

    private function decryptBytes(string $ciphertext, string $disk, string $key, string $password = self::PASSWORD): string
    {
        $in = fopen('php://memory', 'w+b');
        $out = fopen('php://memory', 'w+b');
        fwrite($in, $ciphertext);
        rewind($in);
        try {
            UploadCipher::decryptStream($in, $out, $disk, $key, $password);
            rewind($out);

            return (string) stream_get_contents($out);
        } finally {
            fclose($in);
            fclose($out);
        }
    }

    /** Attach one or more `r2-media` keys to pet avatars so they count as referenced live media. */
    private function attachMedia(string ...$keys): void
    {
        $owner = User::create([
            'name' => 'M', 'email' => 'm'.uniqid().'@example.com',
            'hashed_password' => Hash::make('secret123'), 'timezone' => 'UTC',
        ]);
        foreach ($keys as $key) {
            $pet = Pet::create(['owner_id' => $owner->id, 'name' => 'Pet', 'weight_unit' => 'kg']);
            $pet->forceFill(['avatar_url' => 'https://media.pawpawcare.app/'.$key])->saveQuietly();
        }
    }

    /** Records pointing at PHOTO and DOC, as in a database restored from the same backup. */
    private function records(): void
    {
        $owner = User::create([
            'name' => 'U', 'email' => 'u'.uniqid().'@example.com',
            'hashed_password' => Hash::make('secret123'), 'timezone' => 'UTC',
        ]);
        $pet = Pet::create(['owner_id' => $owner->id, 'name' => 'Luna', 'weight_unit' => 'kg']);
        $pet->forceFill(['avatar_url' => 'https://media.pawpawcare.app/'.self::PHOTO])->saveQuietly();
        Document::create(['pet_id' => $pet->id, 'title' => 'Lab', 'file_path' => self::DOC, 'mime' => 'application/pdf', 'size_bytes' => 17]);
    }

    // ── Nightly zip excludes R2 uploads ──────────────────────────────────────

    public function test_nightly_zip_contains_only_local_sources_and_not_r2_uploads(): void
    {
        $this->onR2();
        Storage::disk('r2-media')->put(self::PHOTO, 'photo bytes');
        Storage::disk('r2-documents')->put(self::DOC, 'lab result');

        $entries = $this->runZipBackup();

        $this->assertSame(['marker.txt' => 'local source'], $entries);
    }

    // ── Incremental upload backup (uploads:backup) ───────────────────────────

    public function test_uploads_backup_encrypts_each_object_once_and_skips_on_rerun(): void
    {
        $this->onR2();
        $this->attachMedia(self::PHOTO);
        Storage::disk('r2-documents')->put(self::DOC, 'confidential rabies lab result');
        Storage::disk('r2-media')->put(self::PHOTO, 'secret photo bytes');

        $this->artisan('uploads:backup')
            ->expectsOutputToContain('Backed up 2 new upload(s) (0 already backed up)')
            ->assertSuccessful();

        $backup = Storage::disk('backups-local');
        $docEnc = UploadsBackup::backupKey('r2-documents', self::DOC);
        $photoEnc = UploadsBackup::backupKey('r2-media', self::PHOTO);

        $this->assertTrue($backup->exists($docEnc));
        $this->assertTrue($backup->exists($photoEnc));

        $docCipher = (string) $backup->get($docEnc);
        $photoCipher = (string) $backup->get($photoEnc);
        $this->assertStringStartsWith(UploadCipher::MAGIC, $docCipher);
        $this->assertStringNotContainsString('confidential rabies lab result', $docCipher);
        $this->assertStringNotContainsString('secret photo bytes', $photoCipher);
        $this->assertSame('confidential rabies lab result', $this->decryptBytes($docCipher, 'r2-documents', self::DOC));
        $this->assertSame('secret photo bytes', $this->decryptBytes($photoCipher, 'r2-media', self::PHOTO));
        $this->assertDirectoryDoesNotExist(UploadsBackup::tempRoot());

        // Re-running skips already-backed-up objects without calling readStream() again.
        $this->attachMedia(self::PHOTO_2);
        $docMock = Mockery::mock(FilesystemAdapter::class);
        $docMock->shouldReceive('listContents')->with('documents', true)->once()
            ->andReturn(new DirectoryListing([new FileAttributes(self::DOC, 30)]));
        $docMock->shouldNotReceive('readStream');
        Storage::set('r2-documents', $docMock);

        $mediaMock = Mockery::mock(FilesystemAdapter::class);
        $mediaMock->shouldReceive('listContents')->with('uploads', true)->once()
            ->andReturn(new DirectoryListing([
                new FileAttributes(self::PHOTO, 18),
                new FileAttributes(self::PHOTO_2, 12),
            ]));
        $mediaMock->shouldNotReceive('readStream')->with(self::PHOTO);
        $stream = fopen('php://memory', 'w+b');
        fwrite($stream, 'second photo');
        rewind($stream);
        $mediaMock->shouldReceive('readStream')->with(self::PHOTO_2)->once()->andReturn($stream);
        Storage::set('r2-media', $mediaMock);

        $this->artisan('uploads:backup')
            ->expectsOutputToContain('Backed up 1 new upload(s) (2 already backed up)')
            ->assertSuccessful();

        $this->assertSame(
            'second photo',
            $this->decryptBytes((string) $backup->get(UploadsBackup::backupKey('r2-media', self::PHOTO_2)), 'r2-media', self::PHOTO_2),
        );
    }

    public function test_local_disks_are_a_clean_noop(): void
    {
        Storage::disk('r2-media')->put(self::PHOTO, 'not in use');

        $this->artisan('uploads:backup')
            ->expectsOutputToContain('Backed up 0 new upload(s)')
            ->assertSuccessful();

        $this->assertSame([], Storage::disk('backups-local')->allFiles());
    }

    public function test_uploads_backup_refuses_when_password_is_missing(): void
    {
        $this->onR2();
        config(['backup.backup.password' => null]);
        Storage::disk('r2-documents')->put(self::DOC, 'lab result');

        $this->artisan('uploads:backup')
            ->expectsOutputToContain('BACKUP_ARCHIVE_PASSWORD')
            ->assertFailed();

        $this->assertSame([], Storage::disk('backups-local')->allFiles());
    }

    // ── UploadCipher streaming & tamper tests ────────────────────────────────

    public function test_cipher_round_trips_empty_boundary_and_multichunk_streams(): void
    {
        $cases = [
            'empty' => '',
            'small' => 'hello pawpaw',
            'exact-one-chunk' => random_bytes(UploadCipher::CHUNK_SIZE),
            'exact-two-chunks' => random_bytes(UploadCipher::CHUNK_SIZE * 2),
            'multi-chunk-odd' => random_bytes(UploadCipher::CHUNK_SIZE * 2 + 12345),
        ];

        foreach ($cases as $label => $plaintext) {
            $ct = $this->encryptBytes($plaintext, 'r2-documents', self::DOC);
            $this->assertSame($plaintext, $this->decryptBytes($ct, 'r2-documents', self::DOC), $label);
        }
    }

    public function test_cipher_rejects_tampering_wrong_password_truncation_trailing_bytes_and_swapped_keys(): void
    {
        $multiChunk = random_bytes(UploadCipher::CHUNK_SIZE + 500);
        $valid = $this->encryptBytes($multiChunk, 'r2-media', self::PHOTO);

        // 1. Wrong password.
        $this->assertCipherFails($valid, 'r2-media', self::PHOTO, 'wrong-password-that-is-still-long-enough');

        // 2. Swapped key (same disk, different key) breaks HKDF info + AAD.
        $this->assertCipherFails($valid, 'r2-media', self::PHOTO_2, self::PASSWORD);

        // 3. Swapped disk (r2-media -> r2-documents) breaks HKDF info + AAD.
        $this->assertCipherFails($valid, 'r2-documents', self::PHOTO, self::PASSWORD);

        // 4. Wrong magic header.
        $badMagic = 'XXXX1'."\0\0\0".substr($valid, 8);
        $this->assertCipherFails($badMagic, 'r2-media', self::PHOTO, self::PASSWORD);

        // 5. Truncated header (< 64 bytes).
        $this->assertCipherFails(substr($valid, 0, 40), 'r2-media', self::PHOTO, self::PASSWORD);

        // 6. Modified ciphertext byte.
        $tampered = $valid;
        $tampered[90] = $tampered[90] ^ "\xFF";
        $this->assertCipherFails($tampered, 'r2-media', self::PHOTO, self::PASSWORD);

        // 7. Truncated stream after a complete valid chunk 1 (missing TAG_FINAL).
        $prefixLen = strlen(UploadCipher::MAGIC) + UploadCipher::SALT_BYTES + SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_HEADERBYTES;
        $firstChunkLen = unpack('Nlen', substr($valid, $prefixLen, 4))['len'];
        $missingFinal = substr($valid, 0, $prefixLen + 4 + $firstChunkLen);
        $this->assertCipherFails($missingFinal, 'r2-media', self::PHOTO, self::PASSWORD);

        // 8. Trailing garbage byte appended after TAG_FINAL.
        $this->assertCipherFails($valid.'X', 'r2-media', self::PHOTO, self::PASSWORD);

        // 9. Zero-length and oversized chunk lengths.
        $zeroLen = substr($valid, 0, $prefixLen).pack('N', 0);
        $this->assertCipherFails($zeroLen, 'r2-media', self::PHOTO, self::PASSWORD);
        $overLen = substr($valid, 0, $prefixLen).pack('N', UploadCipher::CHUNK_SIZE + SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_ABYTES + 1);
        $this->assertCipherFails($overLen, 'r2-media', self::PHOTO, self::PASSWORD);
    }

    private function assertCipherFails(string $ciphertext, string $disk, string $key, string $password): void
    {
        try {
            $this->decryptBytes($ciphertext, $disk, $key, $password);
            $this->fail('Expected decryption to fail.');
        } catch (RuntimeException) {
            $this->addToAssertionCount(1);
        }
    }

    // ── 88-day deletion tombstone & prune-only retention ─────────────────────

    public function test_deleted_upload_is_tombstoned_kept_87_days_and_purged_at_day_88(): void
    {
        $this->onR2();
        $this->attachMedia(self::PHOTO);
        Storage::disk('r2-documents')->put(self::DOC, 'lab result');
        Storage::disk('r2-media')->put(self::PHOTO, 'photo bytes');

        $this->artisan('uploads:backup')->assertSuccessful();

        $backup = Storage::disk('backups-local');
        $docEnc = UploadsBackup::backupKey('r2-documents', self::DOC);
        $docTombstone = UploadsBackup::tombstoneKey('r2-documents', self::DOC);
        $photoEnc = UploadsBackup::backupKey('r2-media', self::PHOTO);

        // User deletes the document from live R2; photo stays live.
        Storage::disk('r2-documents')->delete(self::DOC);

        $this->artisan('uploads:backup')
            ->expectsOutputToContain('1 tombstoned')
            ->assertSuccessful();

        $this->assertTrue($backup->exists($docEnc), 'deleted copy must stay restorable during 88-day window');
        $this->assertTrue($backup->exists($docTombstone));
        $tombstoneData = json_decode((string) $backup->get($docTombstone), true);
        $this->assertIsArray($tombstoneData);
        $this->assertArrayHasKey('deleted_at', $tombstoneData);
        $this->assertIsInt($tombstoneData['timestamp']);

        // Day 87: still present and restorable!
        $this->travel(87)->days();
        $this->artisan('uploads:backup')->assertSuccessful();
        $this->assertTrue($backup->exists($docEnc));
        $this->assertTrue($backup->exists($docTombstone));

        // Day 88: permanently deleted (both .enc and tombstone); live photo untouched.
        $this->travel(1)->days();
        $this->artisan('uploads:backup')
            ->expectsOutputToContain('1 purged')
            ->assertSuccessful();
        $this->assertFalse($backup->exists($docEnc));
        $this->assertFalse($backup->exists($docTombstone));
        $this->assertTrue($backup->exists($photoEnc));
    }

    public function test_prune_only_enforces_88_day_deletion_without_password(): void
    {
        $this->onR2();
        Storage::disk('r2-documents')->put(self::DOC, 'lab result');
        $this->artisan('uploads:backup')->assertSuccessful();

        // Remove live file and lose the archive password: prune-only must still tombstone and purge at day 88!
        Storage::disk('r2-documents')->delete(self::DOC);
        config(['backup.backup.password' => null]);

        $backup = Storage::disk('backups-local');
        $docEnc = UploadsBackup::backupKey('r2-documents', self::DOC);
        $docTombstone = UploadsBackup::tombstoneKey('r2-documents', self::DOC);

        $this->artisan('uploads:backup', ['--prune-only' => true])
            ->expectsOutputToContain('1 tombstoned')
            ->assertSuccessful();
        $this->assertTrue($backup->exists($docEnc));
        $this->assertTrue($backup->exists($docTombstone));

        $this->travel(88)->days();
        $this->artisan('uploads:backup', ['--prune-only' => true])
            ->expectsOutputToContain('1 purged')
            ->assertSuccessful();
        $this->assertFalse($backup->exists($docEnc));
        $this->assertFalse($backup->exists($docTombstone));
    }

    public function test_restored_file_clears_its_stale_tombstone(): void
    {
        $this->onR2();
        Storage::disk('r2-documents')->put(self::DOC, 'lab result');
        $this->artisan('uploads:backup')->assertSuccessful();

        // Delete -> tombstone created.
        Storage::disk('r2-documents')->delete(self::DOC);
        $this->artisan('uploads:backup')->assertSuccessful();

        $backup = Storage::disk('backups-local');
        $docTombstone = UploadsBackup::tombstoneKey('r2-documents', self::DOC);
        $docEnc = UploadsBackup::backupKey('r2-documents', self::DOC);
        $this->assertTrue($backup->exists($docTombstone));

        // Unreferenced re-appearance (e.g. `uploads:restore --include-unreferenced`)
        // must NOT clear the tombstone or reset the 88-day retention clock.
        Storage::disk('r2-documents')->put(self::DOC, 'lab result');
        $this->artisan('uploads:backup')
            ->expectsOutputToContain('0 tombstone(s) cleared')
            ->assertSuccessful();
        $this->assertTrue($backup->exists($docTombstone));

        // Once a DB record references the restored file, the tombstone clears so day 88 never purges it.
        $this->records();
        $this->artisan('uploads:backup')
            ->expectsOutputToContain('1 tombstone(s) cleared')
            ->assertSuccessful();
        $this->assertFalse($backup->exists($docTombstone));

        $this->travel(90)->days();
        $this->artisan('uploads:backup')->assertSuccessful();
        $this->assertTrue($backup->exists($docEnc));
    }

    public function test_referenced_upload_missing_from_live_bucket_is_never_tombstoned_or_purged_and_alerts(): void
    {
        $this->onR2();
        $logs = $this->captureLogs();
        $this->records();
        Storage::disk('r2-documents')->put(self::DOC, 'live medical record');
        Storage::disk('r2-media')->put(self::PHOTO, 'live photo');
        $this->artisan('uploads:backup')->assertSuccessful();

        $backup = Storage::disk('backups-local');
        $docEnc = UploadsBackup::backupKey('r2-documents', self::DOC);
        $docTombstone = UploadsBackup::tombstoneKey('r2-documents', self::DOC);

        // Simulate a compromised uploads key deleting the live document while the DB row still points at it.
        Storage::disk('r2-documents')->delete(self::DOC);

        $this->artisan('uploads:backup')->assertFailed();

        // Must alert immediately, refuse to tombstone, and keep the encrypted copy intact past 88 days.
        $this->assertCount(1, self::only($logs(), 'Referenced upload is missing from live bucket'));
        $this->assertFalse($backup->exists($docTombstone));
        $this->assertTrue($backup->exists($docEnc));

        // Even if a pre-existing expired tombstone somehow existed, a referenced file is never purged.
        $backup->put($docTombstone, json_encode([
            'deleted_at' => now()->subDays(90)->toIso8601String(),
            'timestamp' => now()->subDays(90)->getTimestamp(),
        ]));
        $this->artisan('uploads:backup', ['--prune-only' => true])->assertFailed();
        $this->assertTrue($backup->exists($docEnc));
    }

    public function test_malformed_tombstone_is_logged_and_purged_once_past_88_days_by_mtime(): void
    {
        $this->onR2();
        $logs = $this->captureLogs();
        Storage::disk('r2-documents')->put(self::DOC, 'lab result');
        $this->artisan('uploads:backup')->assertSuccessful();
        Storage::disk('r2-documents')->delete(self::DOC);

        $backup = Storage::disk('backups-local');
        $docEnc = UploadsBackup::backupKey('r2-documents', self::DOC);
        $docTombstone = UploadsBackup::tombstoneKey('r2-documents', self::DOC);
        $backup->put($docTombstone, '{broken json');

        // Fresh malformed tombstone: logged, fails run, keeps .enc for now.
        $this->artisan('uploads:backup')->assertFailed();
        $this->assertTrue($backup->exists($docEnc));
        $this->assertTrue($backup->exists($docTombstone));
        $this->assertCount(1, self::only($logs(), 'Backup tombstone is malformed'));

        // Once lastModified is >= 88 days old, purge anyway so bad JSON can't breach 90-day retention.
        touch($backup->path($docTombstone), now()->subDays(89)->getTimestamp());
        $this->artisan('uploads:backup')->assertFailed();
        $this->assertFalse($backup->exists($docEnc));
        $this->assertFalse($backup->exists($docTombstone));
    }

    public function test_orphan_tombstone_without_encrypted_copy_is_cleaned_up(): void
    {
        $this->onR2();
        $backup = Storage::disk('backups-local');
        $orphan = UploadsBackup::tombstoneKey('r2-documents', self::DOC);
        $backup->put($orphan, json_encode(['deleted_at' => now()->toIso8601String(), 'timestamp' => now()->getTimestamp()]));

        $this->artisan('uploads:backup', ['--prune-only' => true])
            ->expectsOutputToContain('1 purged')
            ->assertSuccessful();

        $this->assertFalse($backup->exists($orphan));
    }

    public function test_documents_are_backed_up_before_media(): void
    {
        $this->onR2();
        $order = [];
        foreach (['r2-documents' => 'documents', 'r2-media' => 'uploads'] as $name => $dir) {
            $mock = Mockery::mock(FilesystemAdapter::class);
            $mock->shouldReceive('listContents')->with($dir, true)->once()->andReturnUsing(function () use (&$order, $name) {
                $order[] = $name;

                return new DirectoryListing([]);
            });
            Storage::set($name, $mock);
        }

        $this->artisan('uploads:backup')->assertSuccessful();

        $this->assertSame(['r2-documents', 'r2-media'], $order);
    }

    public function test_end_to_end_backup_and_restore_preserves_multichunk_and_empty_files(): void
    {
        $this->onR2();
        $this->records();
        $bigDoc = random_bytes(UploadCipher::CHUNK_SIZE * 2 + 777);
        Storage::disk('r2-documents')->put(self::DOC, $bigDoc);
        Storage::disk('r2-media')->put(self::PHOTO, '');

        $this->artisan('uploads:backup')
            ->expectsOutputToContain('Backed up 2 new upload(s)')
            ->assertSuccessful();

        // Simulate losing both live R2 objects, then restore them from encrypted backups.
        Storage::disk('r2-documents')->delete(self::DOC);
        Storage::disk('r2-media')->delete(self::PHOTO);

        $this->artisan('uploads:restore')
            ->expectsOutputToContain('Restored 2 file(s)')
            ->assertSuccessful();

        $this->assertSame($bigDoc, Storage::disk('r2-documents')->get(self::DOC));
        $this->assertSame('', Storage::disk('r2-media')->get(self::PHOTO));
    }

    // ── Failure modes & resilience ───────────────────────────────────────────

    public function test_transient_list_error_never_tombstones_backups_still_purges_expired_and_backs_up_other_bucket(): void
    {
        $this->onR2();
        $logs = $this->captureLogs();

        $oldDoc = 'documents/'.str_repeat('x', 40).'.pdf';
        Storage::disk('r2-documents')->put(self::DOC, 'live lab result');
        Storage::disk('r2-documents')->put($oldDoc, 'old deleted lab');
        $this->artisan('uploads:backup')->assertSuccessful();

        // Tombstone $oldDoc and advance 88 days.
        Storage::disk('r2-documents')->delete($oldDoc);
        $this->artisan('uploads:backup')->assertSuccessful();
        $this->travel(88)->days();

        // Now r2-documents has a transient R2 outage, while r2-media has a new photo.
        $this->attachMedia(self::PHOTO);
        $broken = Mockery::mock(FilesystemAdapter::class);
        $broken->shouldReceive('listContents')->andThrow(new RuntimeException('R2 said 503'));
        Storage::set('r2-documents', $broken);
        Storage::disk('r2-media')->put(self::PHOTO, 'fresh photo');

        $this->artisan('uploads:backup')->assertFailed();

        $backup = Storage::disk('backups-local');
        // Live DOC must NOT be tombstoned during a transient outage.
        $this->assertTrue($backup->exists(UploadsBackup::backupKey('r2-documents', self::DOC)));
        $this->assertFalse($backup->exists(UploadsBackup::tombstoneKey('r2-documents', self::DOC)));
        // Previously expired tombstone STILL got purged.
        $this->assertFalse($backup->exists(UploadsBackup::backupKey('r2-documents', $oldDoc)));
        $this->assertFalse($backup->exists(UploadsBackup::tombstoneKey('r2-documents', $oldDoc)));
        // The other bucket still backed up cleanly.
        $this->assertTrue($backup->exists(UploadsBackup::backupKey('r2-media', self::PHOTO)));

        $errors = self::only($logs(), 'Backup is missing uploads');
        $this->assertCount(1, $errors);
        $this->assertSame('r2-documents', $errors[0]->context['disk']);
        $this->assertSame('R2 said 503', $errors[0]->context['error']);
    }

    public function test_a_file_deleted_mid_run_is_skipped_quietly(): void
    {
        $this->onR2();
        $logs = $this->captureLogs();
        $gone = 'uploads/GoNeGoNeGoNeGoNeGoNeGoNeGoNeGoNeGoNeGoNe.jpg';
        $this->attachMedia($gone, self::PHOTO);
        $disk = Mockery::mock(FilesystemAdapter::class);
        $disk->shouldReceive('listContents')->andReturn(new DirectoryListing([
            new FileAttributes($gone, 5),
            new FileAttributes(self::PHOTO, 11),
        ]));
        $disk->shouldReceive('readStream')->with($gone)->andThrow(UnableToReadFile::fromLocation($gone, 'NoSuchKey'));
        $disk->shouldReceive('fileExists')->with($gone)->andReturn(false);
        $kept = fopen('php://memory', 'w+b');
        fwrite($kept, 'photo bytes');
        rewind($kept);
        $disk->shouldReceive('readStream')->with(self::PHOTO)->andReturn($kept);
        Storage::set('r2-media', $disk);

        $this->artisan('uploads:backup')->assertSuccessful();

        $backup = Storage::disk('backups-local');
        $this->assertTrue($backup->exists(UploadsBackup::backupKey('r2-media', self::PHOTO)));
        $this->assertFalse($backup->exists(UploadsBackup::backupKey('r2-media', $gone)));
        $this->assertSame([], self::only($logs(), 'Backup is missing uploads'));
    }

    public function test_truncated_download_is_rejected_without_storing_corrupt_copy_and_remaining_files_continue(): void
    {
        $this->onR2();
        $logs = $this->captureLogs();
        $this->attachMedia(self::PHOTO, self::PHOTO_2);

        $flaky = Mockery::mock(FilesystemAdapter::class);
        $flaky->shouldReceive('listContents')->andReturn(new DirectoryListing([
            new FileAttributes(self::PHOTO, 100),
            new FileAttributes(self::PHOTO_2, 10),
        ]));
        $short = fopen('php://memory', 'w+b');
        fwrite($short, 'cut off');
        rewind($short);
        $good = fopen('php://memory', 'w+b');
        fwrite($good, 'good bytes');
        rewind($good);
        $flaky->shouldReceive('readStream')->with(self::PHOTO)->andReturn($short);
        $flaky->shouldReceive('readStream')->with(self::PHOTO_2)->andReturn($good);
        Storage::set('r2-media', $flaky);

        $this->artisan('uploads:backup')->assertFailed();

        $backup = Storage::disk('backups-local');
        $this->assertFalse($backup->exists(UploadsBackup::backupKey('r2-media', self::PHOTO)));
        $this->assertTrue($backup->exists(UploadsBackup::backupKey('r2-media', self::PHOTO_2)));
        $errors = self::only($logs(), 'Backup is missing uploads');
        $this->assertCount(1, $errors);
        $this->assertStringContainsString('copied 7 of 100 bytes', $errors[0]->context['error']);
    }

    public function test_backup_disk_size_mismatch_deletes_corrupt_encrypted_object_and_fails(): void
    {
        $this->onR2();
        $logs = $this->captureLogs();
        Storage::disk('r2-documents')->put(self::DOC, 'lab result');

        $expectedPath = UploadsBackup::backupKey('r2-documents', self::DOC);
        $backupMock = Mockery::mock(FilesystemAdapter::class);
        $backupMock->shouldReceive('listContents')->andReturn(new DirectoryListing([]));
        $backupMock->shouldReceive('writeStream')->with($expectedPath, Mockery::any())->once();
        $backupMock->shouldReceive('size')->with($expectedPath)->once()->andReturn(3);
        $backupMock->shouldReceive('delete')->with($expectedPath)->once();
        Storage::set('backups-local', $backupMock);

        $this->artisan('uploads:backup')->assertFailed();

        $errors = self::only($logs(), 'Backup is missing uploads');
        $this->assertCount(1, $errors);
        $this->assertStringContainsString('encrypted size on backup disk was 3', $errors[0]->context['error']);
    }

    public function test_only_names_the_app_writes_are_copied(): void
    {
        $this->onR2();
        $logs = $this->captureLogs();
        Storage::disk('r2-media')->put('uploads/evil.html', '<script>');
        Storage::disk('r2-media')->put('uploads/nested/'.basename(self::PHOTO), 'nested');

        $this->artisan('uploads:backup')->assertSuccessful();

        $this->assertSame([], Storage::disk('backups-local')->allFiles());
        $this->assertCount(2, self::only($logs(), 'Backup skipped an unexpected upload key'));

        foreach (['uploads/../../.env', self::PHOTO."\n", 'uploads/'.str_repeat('a', 39).'.jpg', 'documents/'.str_repeat('a', 40).'.pdf'] as $key) {
            $this->assertFalse(UploadsBackup::isSafeKey('r2-media', $key), json_encode($key));
        }
        $this->assertTrue(UploadsBackup::isSafeKey('r2-documents', self::DOC));
        // Older uploads kept their original extension; they're still backed up.
        $this->assertTrue(UploadsBackup::isSafeKey('r2-media', 'uploads/'.str_repeat('a', 40).'.bmp'));
    }

    // ── Staging temp sweep ───────────────────────────────────────────────────

    public function test_staging_root_falls_back_like_spatie(): void
    {
        config(['backup.backup.temporary_directory' => null]);

        $this->assertSame(storage_path('app/backup-temp').DIRECTORY_SEPARATOR.'temp', UploadsBackup::stagingRoot());
        $this->artisan('backup:sweep-temp')->assertSuccessful();
    }

    public function test_sweep_deletes_only_an_abandoned_staging_folder(): void
    {
        $root = UploadsBackup::stagingRoot();
        File::ensureDirectoryExists("{$root}/r2-documents/documents");
        File::put("{$root}/r2-documents/".self::DOC, 'lab result');

        $this->artisan('backup:sweep-temp')->expectsOutputToContain('may still be running')->assertSuccessful();
        $this->assertFileExists("{$root}/r2-documents/".self::DOC);

        $old = now()->subHours(7)->getTimestamp();
        touch("{$root}/r2-documents/".self::DOC, $old);
        touch("{$root}/r2-documents/documents", $old);
        touch("{$root}/r2-documents", $old);
        touch($root, $old);

        $this->artisan('backup:sweep-temp')->assertSuccessful();
        $this->assertDirectoryDoesNotExist($root);
    }

    // ── Encrypted restore from backups disk (default uploads:restore) ────────

    private function seedEncryptedBackups(): void
    {
        $backup = Storage::disk('backups-local');
        $backup->put(
            UploadsBackup::backupKey('r2-media', self::PHOTO),
            $this->encryptBytes('backup photo', 'r2-media', self::PHOTO),
        );
        $backup->put(
            UploadsBackup::backupKey('r2-media', self::DELETED_PHOTO),
            $this->encryptBytes('a photo its owner deleted', 'r2-media', self::DELETED_PHOTO),
        );
        $backup->put(
            UploadsBackup::backupKey('r2-documents', self::DOC),
            $this->encryptBytes('backup lab result', 'r2-documents', self::DOC),
        );
        $backup->put(
            UploadsBackup::BACKUP_PREFIX.'/r2-media/uploads/page.html.enc',
            $this->encryptBytes('<script>', 'r2-media', 'uploads/page.html'),
        );
    }

    public function test_encrypted_restore_puts_back_referenced_files_only_and_never_overwrites(): void
    {
        $this->onR2();
        $this->records();
        $this->seedEncryptedBackups();
        Storage::disk('r2-documents')->put(self::DOC, 'newer lab result');

        $this->artisan('uploads:restore')
            ->expectsOutputToContain('Restored 1 file(s); 1 already on R2 and left alone; 1 no record points at (left out); 1 skipped.')
            ->assertSuccessful();

        $this->assertSame('backup photo', Storage::disk('r2-media')->get(self::PHOTO));
        $this->assertSame('newer lab result', Storage::disk('r2-documents')->get(self::DOC));
        $this->assertFalse(Storage::disk('r2-media')->exists(self::DELETED_PHOTO), 'a deleted photo was made public again');
        $this->assertFalse(Storage::disk('r2-media')->exists('uploads/page.html'));
        $this->assertDirectoryDoesNotExist(UploadsBackup::stagingRoot());
    }

    public function test_encrypted_restore_dry_run_writes_nothing(): void
    {
        $this->onR2();
        $this->records();
        $this->seedEncryptedBackups();

        $this->artisan('uploads:restore', ['--dry-run' => true])
            ->expectsOutputToContain('Would restore 2 file(s)')
            ->assertSuccessful();

        $this->assertSame([], Storage::disk('r2-media')->allFiles());
        $this->assertSame([], Storage::disk('r2-documents')->allFiles());
    }

    public function test_encrypted_restore_can_include_unreferenced_files_while_blocking_active_content(): void
    {
        $this->onR2();
        $this->seedEncryptedBackups();

        $svg = 'uploads/'.str_repeat('s', 40).'.svg';
        Storage::disk('backups-local')->put(
            UploadsBackup::backupKey('r2-media', $svg),
            $this->encryptBytes('<svg onload="alert(1)"/>', 'r2-media', $svg),
        );

        $this->artisan('uploads:restore', ['--include-unreferenced' => true])
            ->expectsOutputToContain('Restored 3 file(s); 0 already on R2 and left alone; 0 no record points at; 2 skipped.')
            ->assertSuccessful();

        $this->assertSame('a photo its owner deleted', Storage::disk('r2-media')->get(self::DELETED_PHOTO));
        $this->assertFalse(Storage::disk('r2-media')->exists($svg), 'active content on the public media domain');
    }

    public function test_encrypted_restore_removes_bad_size_mismatch_copy_and_fails(): void
    {
        $this->onR2();
        $this->records();
        $this->seedEncryptedBackups();
        Storage::disk('r2-documents')->put(self::DOC, 'already there');

        $disk = Mockery::mock(FilesystemAdapter::class);
        $disk->shouldReceive('exists')->with(self::PHOTO)->andReturn(false);
        $disk->shouldReceive('writeStream')->once();
        $disk->shouldReceive('size')->with(self::PHOTO)->andReturn(3);
        $disk->shouldReceive('delete')->with(self::PHOTO)->once();
        Storage::set('r2-media', $disk);

        $this->artisan('uploads:restore')
            ->expectsOutputToContain('removed again; re-run to retry')
            ->assertFailed();
    }

    public function test_encrypted_restore_refuses_corrupt_ciphertext_or_wrong_password_without_touching_r2(): void
    {
        $this->onR2();
        $this->records();
        $this->seedEncryptedBackups();

        // Wrong password.
        config(['backup.backup.password' => 'a-different-password-over-24-chars']);
        $this->artisan('uploads:restore')
            ->expectsOutputToContain('failed authentication')
            ->assertFailed();
        $this->assertSame([], Storage::disk('r2-documents')->allFiles());
        $this->assertSame([], Storage::disk('r2-media')->allFiles());

        // Correct password, tampered ciphertext.
        config(['backup.backup.password' => self::PASSWORD]);
        $docPath = UploadsBackup::backupKey('r2-documents', self::DOC);
        $bytes = (string) Storage::disk('backups-local')->get($docPath);
        $bytes[strlen($bytes) - 1] = $bytes[strlen($bytes) - 1] ^ "\x01";
        Storage::disk('backups-local')->put($docPath, $bytes);

        $this->artisan('uploads:restore')
            ->expectsOutputToContain('failed authentication')
            ->assertFailed();
        $this->assertFalse(Storage::disk('r2-documents')->exists(self::DOC));
        // A single corrupted file must not block restoring the remaining healthy files.
        $this->assertTrue(Storage::disk('r2-media')->exists(self::PHOTO));
        $this->assertSame('backup photo', Storage::disk('r2-media')->get(self::PHOTO));
        $this->assertDirectoryDoesNotExist(UploadsBackup::tempRoot());

        // Swapped ciphertext object placed under another key fails AAD verification without touching R2.
        $swappedCipher = $this->encryptBytes('wrong key file', 'r2-media', self::PHOTO_2);
        Storage::disk('backups-local')->put(UploadsBackup::backupKey('r2-documents', self::DOC), $swappedCipher);

        $this->artisan('uploads:restore')
            ->expectsOutputToContain('failed authentication')
            ->assertFailed();
        $this->assertFalse(Storage::disk('r2-documents')->exists(self::DOC));
        $this->assertDirectoryDoesNotExist(UploadsBackup::tempRoot());
    }

    public function test_encrypted_restore_refuses_when_uploads_are_not_on_r2_or_password_missing(): void
    {
        $this->seedEncryptedBackups();

        $this->artisan('uploads:restore')
            ->expectsOutputToContain("Uploads don't use R2")
            ->assertFailed();

        $this->onR2();
        config(['backup.backup.password' => null]);
        $this->artisan('uploads:restore')
            ->expectsOutputToContain('BACKUP_ARCHIVE_PASSWORD')
            ->assertFailed();
    }

    // ── Legacy folder restore (pre-migration unzipped archive) ───────────────

    private function extracted(): string
    {
        $dir = "{$this->tmp}/restore";
        File::ensureDirectoryExists("{$dir}/r2-media/uploads");
        File::ensureDirectoryExists("{$dir}/r2-documents/documents");
        File::put("{$dir}/r2-media/".self::PHOTO, 'backup photo');
        File::put("{$dir}/r2-media/".self::DELETED_PHOTO, 'a photo its owner deleted');
        File::put("{$dir}/r2-documents/".self::DOC, 'backup lab result');
        File::put("{$dir}/r2-media/uploads/page.html", '<script>');

        return $dir;
    }

    public function test_legacy_restore_puts_back_referenced_files_only_and_never_overwrites(): void
    {
        $this->onR2();
        $this->records();
        Storage::disk('r2-documents')->put(self::DOC, 'newer lab result');

        $this->artisan('uploads:restore', ['path' => $this->extracted()])
            ->expectsOutputToContain('Restored 1 file(s); 1 already on R2 and left alone; 1 no record points at (left out); 1 skipped.')
            ->assertSuccessful();

        $this->assertSame('backup photo', Storage::disk('r2-media')->get(self::PHOTO));
        $this->assertSame('newer lab result', Storage::disk('r2-documents')->get(self::DOC));
        $this->assertFalse(Storage::disk('r2-media')->exists(self::DELETED_PHOTO), 'a deleted photo was made public again');
        $this->assertFalse(Storage::disk('r2-media')->exists('uploads/page.html'));
    }

    public function test_legacy_restore_can_include_unreferenced_files_on_request(): void
    {
        $this->onR2();

        $dir = $this->extracted();
        $svg = 'uploads/'.str_repeat('s', 40).'.svg';
        File::put("{$dir}/r2-media/{$svg}", '<svg onload="alert(1)"/>');

        $this->artisan('uploads:restore', ['path' => $dir, '--include-unreferenced' => true])
            ->expectsOutputToContain('Restored 3 file(s); 0 already on R2 and left alone; 0 no record points at; 2 skipped.')
            ->assertSuccessful();

        $this->assertTrue(Storage::disk('r2-media')->exists(self::DELETED_PHOTO));
        $this->assertFalse(Storage::disk('r2-media')->exists($svg), 'active content on the public media domain');
    }

    public function test_legacy_restore_dry_run_and_bad_config_guards(): void
    {
        $this->onR2();
        $this->records();

        $this->artisan('uploads:restore', ['path' => $this->extracted(), '--dry-run' => true])
            ->expectsOutputToContain('Would restore 2 file(s)')
            ->assertSuccessful();
        $this->assertSame([], Storage::disk('r2-media')->allFiles());
        $this->assertSame([], Storage::disk('r2-documents')->allFiles());

        config([
            'filesystems.uploads.public_disk' => 'public',
            'filesystems.uploads.private_disk' => 'local',
        ]);
        $this->artisan('uploads:restore', ['path' => $this->extracted()])
            ->expectsOutputToContain("uploads don't use r2-media")
            ->assertFailed();
        $this->artisan('uploads:restore', ['path' => "{$this->tmp}/missing"])->assertFailed();
    }

    // ── Security & operational hardening tests ───────────────────────────────

    public function test_unreferenced_media_files_are_not_backed_up_until_attached(): void
    {
        $this->onR2();
        $this->attachMedia(self::PHOTO);
        Storage::disk('r2-media')->put(self::PHOTO, 'attached pet photo');
        Storage::disk('r2-media')->put(self::PHOTO_2, 'abandoned unattached upload');

        $this->artisan('uploads:backup')
            ->expectsOutputToContain('Backed up 1 new upload(s)')
            ->assertSuccessful();

        $backup = Storage::disk('backups-local');
        $this->assertTrue($backup->exists(UploadsBackup::backupKey('r2-media', self::PHOTO)));
        $this->assertFalse($backup->exists(UploadsBackup::backupKey('r2-media', self::PHOTO_2)));
    }

    public function test_size_mismatch_with_live_file_preserves_existing_backup_and_alerts(): void
    {
        $this->onR2();
        $logs = $this->captureLogs();
        Storage::disk('r2-documents')->put(self::DOC, 'original confidential lab report');

        $this->artisan('uploads:backup')->assertSuccessful();

        $backupPath = UploadsBackup::backupKey('r2-documents', self::DOC);
        $originalCipher = (string) Storage::disk('backups-local')->get($backupPath);

        // Simulate a compromised uploads key overwriting the live object with empty/junk bytes.
        Storage::disk('r2-documents')->put(self::DOC, 'junk');

        $this->artisan('uploads:backup')->assertFailed();

        // The existing good backup must NOT be overwritten, and Sentry must be alerted.
        $this->assertSame($originalCipher, (string) Storage::disk('backups-local')->get($backupPath));
        $this->assertSame('original confidential lab report', $this->decryptBytes($originalCipher, 'r2-documents', self::DOC));
        $this->assertCount(1, self::only($logs(), 'Upload backup size mismatch with live file'));
    }

    public function test_inactive_r2_disk_still_purges_expired_tombstones_and_alerts_on_remaining_copies(): void
    {
        $logs = $this->captureLogs();
        // Uploads switched back to local (default), but old R2 backups and an expired tombstone remain.
        $expired = 'documents/'.str_repeat('e', 40).'.pdf';
        $kept = self::DOC;
        $backup = Storage::disk('backups-local');
        $backup->put(UploadsBackup::backupKey('r2-documents', $expired), $this->encryptBytes('old', 'r2-documents', $expired));
        $backup->put(UploadsBackup::tombstoneKey('r2-documents', $expired), json_encode([
            'deleted_at' => now()->subDays(90)->toIso8601String(),
            'timestamp' => now()->subDays(90)->getTimestamp(),
        ]));
        $backup->put(UploadsBackup::backupKey('r2-documents', $kept), $this->encryptBytes('leftover', 'r2-documents', $kept));

        $this->artisan('uploads:backup', ['--prune-only' => true])->assertFailed();

        // Expired copy still purged despite inactive disk; remaining copy logged an alert.
        $this->assertFalse($backup->exists(UploadsBackup::backupKey('r2-documents', $expired)));
        $this->assertFalse($backup->exists(UploadsBackup::tombstoneKey('r2-documents', $expired)));
        $this->assertCount(1, self::only($logs(), 'Upload backups exist for an inactive disk'));
    }

    public function test_mass_tombstoning_and_storage_alert_threshold_log_errors(): void
    {
        $this->onR2();
        $logs = $this->captureLogs();
        $backup = Storage::disk('backups-local');

        // Seed 10 backed-up documents on backup disk, then empty the live bucket.
        for ($i = 0; $i < 10; $i++) {
            $key = 'documents/'.str_pad((string) $i, 40, 'a', STR_PAD_LEFT).'.pdf';
            $backup->put(UploadsBackup::backupKey('r2-documents', $key), $this->encryptBytes(str_repeat('x', 120000), 'r2-documents', $key));
        }

        // Alert threshold of 1 MB (10 * ~120 KB ≈ 1.2 MB > 1 MB).
        config(['backup.uploads.alert_megabytes' => 1]);

        $this->artisan('uploads:backup')->assertSuccessful();

        $this->assertCount(1, self::only($logs(), 'Backup tombstoned a large share of uploads'));
        $this->assertCount(1, self::only($logs(), 'Upload backups exceeded alert threshold'));
    }

    public function test_sweep_backup_temp_also_sweeps_abandoned_upload_temp_folder(): void
    {
        $root = UploadsBackup::tempRoot();
        File::ensureDirectoryExists("{$root}/uploads-enc-deadbeef");
        $file = "{$root}/uploads-enc-deadbeef/partial.enc";
        File::put($file, 'ciphertext');

        $old = now()->subHours(7)->getTimestamp();
        touch($file, $old);
        touch("{$root}/uploads-enc-deadbeef", $old);
        touch($root, $old);

        $this->artisan('backup:sweep-temp')->assertSuccessful();
        $this->assertDirectoryDoesNotExist($root);
    }
}
