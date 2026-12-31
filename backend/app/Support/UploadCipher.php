<?php

namespace App\Support;

use RuntimeException;

/**
 * Streaming authenticated encryption for incremental R2 upload backups using
 * libsodium's XChaCha20-Poly1305 secretstream (docs/backups.md).
 *
 * Wire format:
 *   [8-byte magic "PPCU1\0\0\0"]
 *   [32-byte per-file random salt]
 *   [24-byte secretstream header]
 *   N * ([4-byte big-endian uint32 chunk_len][encrypted_chunk])
 *
 * Key derivation: HKDF-SHA256 from BACKUP_ARCHIVE_PASSWORD with the 32-byte
 * random salt and info = "pawpawcare-upload-backup-v1|<disk>/<key>". The same
 * context string is passed as Associated Data (AAD) on every chunk, binding
 * each ciphertext object strictly to its disk and key so objects cannot be
 * swapped across keys in the backups bucket.
 */
class UploadCipher
{
    public const MAGIC = "PPCU1\0\0\0";

    public const SALT_BYTES = 32;

    public const CHUNK_SIZE = 65536;

    private const CONTEXT_PREFIX = 'pawpawcare-upload-backup-v1|';

    public static function context(string $disk, string $key): string
    {
        return self::CONTEXT_PREFIX."{$disk}/{$key}";
    }

    /**
     * Exact ciphertext byte length produced by encryptStream() for a plaintext
     * of $plaintextBytes. Used to spot truncated/corrupt copies on the backup
     * disk without re-downloading them.
     */
    public static function expectedCiphertextSize(int $plaintextBytes): int
    {
        if ($plaintextBytes < 0) {
            throw new RuntimeException('Plaintext size cannot be negative.');
        }

        $headerBytes = strlen(self::MAGIC) + self::SALT_BYTES + SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_HEADERBYTES;
        $chunks = $plaintextBytes === 0 ? 1 : intdiv($plaintextBytes + self::CHUNK_SIZE - 1, self::CHUNK_SIZE);
        $perChunkOverhead = 4 + SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_ABYTES;

        return $headerBytes + $plaintextBytes + ($chunks * $perChunkOverhead);
    }

    /**
     * Stream-encrypt $in to $out without buffering the whole object in memory.
     *
     * @param  resource  $in
     * @param  resource  $out
     * @return array{plaintext_bytes: int, ciphertext_bytes: int}
     */
    public static function encryptStream(
        $in,
        $out,
        string $disk,
        string $key,
        string $password,
        ?int $expectedPlaintextBytes = null,
    ): array {
        $aad = self::context($disk, $key);
        $salt = random_bytes(self::SALT_BYTES);
        $derivedKey = self::deriveKey($password, $salt, $aad);
        $state = null;

        try {
            [$state, $header] = sodium_crypto_secretstream_xchacha20poly1305_init_push($derivedKey);

            $prefix = self::MAGIC.$salt.$header;
            self::writeAll($out, $prefix);
            $ciphertextBytes = strlen($prefix);
            $plaintextBytes = 0;

            $current = self::readChunk($in, self::CHUNK_SIZE);
            if ($current === '') {
                $ct = sodium_crypto_secretstream_xchacha20poly1305_push(
                    $state,
                    '',
                    $aad,
                    SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_TAG_FINAL,
                );
                $frame = pack('N', strlen($ct)).$ct;
                self::writeAll($out, $frame);
                $ciphertextBytes += strlen($frame);
            } else {
                while (true) {
                    $plaintextBytes += strlen($current);
                    $next = self::readChunk($in, self::CHUNK_SIZE);
                    $isFinal = $next === '';
                    $tag = $isFinal
                        ? SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_TAG_FINAL
                        : SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_TAG_MESSAGE;

                    $ct = sodium_crypto_secretstream_xchacha20poly1305_push($state, $current, $aad, $tag);
                    $frame = pack('N', strlen($ct)).$ct;
                    self::writeAll($out, $frame);
                    $ciphertextBytes += strlen($frame);

                    if ($isFinal) {
                        break;
                    }
                    $current = $next;
                }
            }

            if ($expectedPlaintextBytes !== null && $plaintextBytes !== $expectedPlaintextBytes) {
                throw new RuntimeException("copied {$plaintextBytes} of {$expectedPlaintextBytes} bytes");
            }

            return [
                'plaintext_bytes' => $plaintextBytes,
                'ciphertext_bytes' => $ciphertextBytes,
            ];
        } finally {
            sodium_memzero($derivedKey);
            if (is_string($state)) {
                sodium_memzero($state);
            }
        }
    }

    /**
     * Stream-decrypt $in to $out with strict fail-closed verification: checks
     * magic header, salt/header length, chunk bounds, Poly1305 tag + AAD on
     * every chunk, presence of TAG_FINAL, and zero trailing bytes after it.
     *
     * @param  resource  $in
     * @param  resource  $out
     * @return int decrypted plaintext bytes written
     */
    public static function decryptStream($in, $out, string $disk, string $key, string $password): int
    {
        $aad = self::context($disk, $key);
        $magicLen = strlen(self::MAGIC);
        $headerLen = SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_HEADERBYTES;
        $prefixLen = $magicLen + self::SALT_BYTES + $headerLen;

        $prefix = self::readChunk($in, $prefixLen);
        if (strlen($prefix) !== $prefixLen) {
            throw new RuntimeException('Encrypted upload header is truncated.');
        }

        $magic = substr($prefix, 0, $magicLen);
        if (! hash_equals(self::MAGIC, $magic)) {
            throw new RuntimeException('Encrypted upload magic header mismatch.');
        }

        $salt = substr($prefix, $magicLen, self::SALT_BYTES);
        $header = substr($prefix, $magicLen + self::SALT_BYTES, $headerLen);

        $derivedKey = self::deriveKey($password, $salt, $aad);
        $state = null;

        try {
            $state = sodium_crypto_secretstream_xchacha20poly1305_init_pull($header, $derivedKey);
            $minChunkLen = SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_ABYTES;
            $maxChunkLen = self::CHUNK_SIZE + SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_ABYTES;
            $finalSeen = false;
            $plaintextBytes = 0;

            while (true) {
                $lenBytes = self::readChunk($in, 4);
                if ($lenBytes === '') {
                    break;
                }
                if (strlen($lenBytes) !== 4) {
                    throw new RuntimeException('Encrypted upload chunk length is truncated.');
                }

                $chunkLen = unpack('Nlen', $lenBytes)['len'];
                if ($chunkLen < $minChunkLen || $chunkLen > $maxChunkLen) {
                    throw new RuntimeException("Encrypted upload chunk length {$chunkLen} is invalid.");
                }

                $ciphertext = self::readChunk($in, $chunkLen);
                if (strlen($ciphertext) !== $chunkLen) {
                    throw new RuntimeException('Encrypted upload chunk is truncated.');
                }

                $pulled = sodium_crypto_secretstream_xchacha20poly1305_pull($state, $ciphertext, $aad);
                if ($pulled === false) {
                    throw new RuntimeException('Encrypted upload failed authentication (wrong password, tampered data, or key mismatch).');
                }

                [$plaintext, $tag] = $pulled;
                if ($plaintext !== '') {
                    self::writeAll($out, $plaintext);
                    $plaintextBytes += strlen($plaintext);
                }

                if ($tag === SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_TAG_FINAL) {
                    $finalSeen = true;
                    if (self::readChunk($in, 1) !== '') {
                        throw new RuntimeException('Encrypted upload has unexpected trailing bytes after final chunk.');
                    }
                    break;
                }

                if ($tag !== SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_TAG_MESSAGE) {
                    throw new RuntimeException("Encrypted upload has unexpected chunk tag {$tag}.");
                }
            }

            if (! $finalSeen) {
                throw new RuntimeException('Encrypted upload ended before final authentication tag.');
            }

            return $plaintextBytes;
        } finally {
            sodium_memzero($derivedKey);
            if (is_string($state)) {
                sodium_memzero($state);
            }
        }
    }

    private static function deriveKey(string $password, string $salt, string $context): string
    {
        $secret = trim($password);
        if ($secret === '') {
            throw new RuntimeException('Backup encryption password is empty.');
        }

        return hash_hkdf(
            'sha256',
            $secret,
            SODIUM_CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_KEYBYTES,
            $context,
            $salt,
        );
    }

    /**
     * Read up to $size bytes from $in, looping past short reads until $size
     * bytes are collected or EOF is reached.
     *
     * @param  resource  $in
     */
    private static function readChunk($in, int $size): string
    {
        $buf = '';
        while (strlen($buf) < $size && ! feof($in)) {
            $part = fread($in, $size - strlen($buf));
            if ($part === false) {
                throw new RuntimeException('Failed reading stream.');
            }
            if ($part === '') {
                break;
            }
            $buf .= $part;
        }

        return $buf;
    }

    /** @param  resource  $out */
    private static function writeAll($out, string $data): void
    {
        $total = strlen($data);
        $written = 0;
        while ($written < $total) {
            $n = fwrite($out, substr($data, $written));
            if ($n === false || $n === 0) {
                throw new RuntimeException('Failed writing stream.');
            }
            $written += $n;
        }
    }
}
