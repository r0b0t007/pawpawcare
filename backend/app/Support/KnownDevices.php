<?php

namespace App\Support;

use App\Models\KnownDevice;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Device-bound recognition tokens (OWASP device-cookie pattern, #195).
 *
 * A phone that has signed in, refreshed its session, or completed a password
 * reset holds an opaque 256-bit token and sends it on auth endpoints in the
 * X-Device-Token header. Only the SHA-256 hash is stored in `known_devices`,
 * bound to the account's current credential hash (same HMAC binding as
 * KnownNetworks): a password reset, a Google/Apple link (which drops the
 * password), or an account delete/recreate invalidates prior device tokens
 * immediately.
 *
 * Recognized devices receive their own rate-limit and login-failure budgets
 * independent of source IP, so an owner whose mobile IP rotates — or who
 * shares a carrier-NAT address with a noisy stranger — stays unblocked while
 * still bounded by per-device ceilings.
 */
final class KnownDevices
{
    public const HEADER = 'X-Device-Token';

    /** How long a device stays recognized after its last sign-in or refresh. */
    public const DAYS = 90;

    /** Maximum recognized devices kept per account (most recently used). */
    public const MAX = 5;

    /** Raw token entropy in bytes (32 bytes = 64 hex chars). */
    public const TOKEN_BYTES = 32;

    /** Extract a syntactically valid 64-hex token from the request, or null. */
    public static function fromRequest(Request $request): ?string
    {
        $raw = $request->header(self::HEADER);
        if (! is_string($raw) || ! self::isValidToken($raw)) {
            return null;
        }

        return strtolower($raw);
    }

    /** HMAC binding a device row to this user and their current password hash. */
    public static function credential(User $user): string
    {
        return hash_hmac('sha256', $user->id.'|'.($user->hashed_password ?? ''), (string) config('app.key'));
    }

    /**
     * Match a raw device token against $user's live, current-credential rows.
     * Returns the matched KnownDevice UUID (safe to use as a rate-limit key) or null.
     * Best-effort: a missing table during a deploy window or transient DB error
     * falls back to unrecognized rather than breaking auth.
     */
    public static function match(?User $user, ?string $rawToken): ?string
    {
        if ($user === null || $rawToken === null || ! self::isValidToken($rawToken)) {
            return null;
        }

        try {
            $row = KnownDevice::where('token_hash', hash('sha256', strtolower($rawToken)))
                ->where('user_id', $user->id)
                ->where('expires_at', '>', now())
                ->first();
        } catch (Throwable $e) {
            Log::warning('KnownDevices match failed', ['error' => $e->getMessage()]);

            return null;
        }

        if ($row === null || ! hash_equals((string) $row->credential_hash, self::credential($user))) {
            return null;
        }

        return (string) $row->id;
    }

    /**
     * Match a raw device token for an unauthenticated email-addressed endpoint
     * (login, forgot-password, password-reset rate limiters).
     *
     * Looks up by unique `token_hash` first so malformed/unknown tokens fast-path
     * out without revealing email existence or letting callers mint unbounded
     * rate-limit cache keys.
     */
    public static function matchForEmail(string $email, ?string $rawToken): ?string
    {
        return self::matchForEmailWithUser($email, $rawToken)['device_id'] ?? null;
    }

    /**
     * Like matchForEmail(), returning both the matched device UUID and owning
     * user UUID so rate limiters can apply an account-wide ceiling across all
     * recognized devices (stopping a stolen refresh token from minting fresh
     * device rows to multiply guessing budgets).
     *
     * @return array{device_id: string, user_id: string}|null
     */
    public static function matchForEmailWithUser(string $email, ?string $rawToken): ?array
    {
        if ($rawToken === null || ! self::isValidToken($rawToken)) {
            return null;
        }

        $normalizedEmail = strtolower(trim($email));
        if ($normalizedEmail === '') {
            return null;
        }

        try {
            $row = KnownDevice::with('user')
                ->where('token_hash', hash('sha256', strtolower($rawToken)))
                ->where('expires_at', '>', now())
                ->first();
        } catch (Throwable $e) {
            Log::warning('KnownDevices lookup failed', ['error' => $e->getMessage()]);

            return null;
        }

        if ($row === null || $row->user === null) {
            return null;
        }

        if (strtolower($row->user->email) !== $normalizedEmail) {
            return null;
        }

        if (! hash_equals((string) $row->credential_hash, self::credential($row->user))) {
            return null;
        }

        return [
            'device_id' => (string) $row->id,
            'user_id' => (string) $row->user_id,
        ];
    }

    /**
     * Touch an existing matching device token in-place (preserving other devices
     * across hourly refreshes), or mint a fresh token and enforce MAX per user.
     *
     * Best-effort (like KnownNetworks::remember): optional device bookkeeping
     * must never turn a committed login, signup, refresh, or password reset
     * into a 500 (e.g. during a deploy window before migrations finish or on a
     * transient DB lock). Returns null on failure so callers omit the field.
     */
    public static function issueOrTouch(User $user, ?string $currentToken = null): ?string
    {
        try {
            $now = now();
            $expiresAt = $now->copy()->addDays(self::DAYS);
            $credential = self::credential($user);

            if ($currentToken !== null && self::isValidToken($currentToken)) {
                $normalizedToken = strtolower($currentToken);
                $existing = KnownDevice::where('token_hash', hash('sha256', $normalizedToken))
                    ->where('user_id', $user->id)
                    ->where('expires_at', '>', $now)
                    ->first();

                if ($existing !== null && hash_equals((string) $existing->credential_hash, $credential)) {
                    $existing->forceFill([
                        'last_used_at' => $now,
                        'expires_at' => $expiresAt,
                    ])->save();

                    return $normalizedToken;
                }
            }

            $rawToken = bin2hex(random_bytes(self::TOKEN_BYTES));

            // Retry up to 3 times on transient deadlocks, and target stale rows
            // by primary key only when present (avoiding InnoDB empty-gap locks).
            DB::transaction(function () use ($user, $rawToken, $credential, $now, $expiresAt) {
                $staleIds = KnownDevice::where('user_id', $user->id)
                    ->where(fn ($q) => $q->where('credential_hash', '!=', $credential)
                        ->orWhere('expires_at', '<=', $now))
                    ->pluck('id');
                if ($staleIds->isNotEmpty()) {
                    KnownDevice::whereIn('id', $staleIds)->delete();
                }

                KnownDevice::create([
                    'user_id' => $user->id,
                    'token_hash' => hash('sha256', $rawToken),
                    'credential_hash' => $credential,
                    'last_used_at' => $now,
                    'expires_at' => $expiresAt,
                ]);

                $keepIds = KnownDevice::where('user_id', $user->id)
                    ->orderByDesc('last_used_at')
                    ->orderByDesc('created_at')
                    ->orderByDesc('id')
                    ->limit(self::MAX)
                    ->pluck('id');

                if ($keepIds->count() === self::MAX) {
                    $evictIds = KnownDevice::where('user_id', $user->id)
                        ->whereNotIn('id', $keepIds)
                        ->pluck('id');
                    if ($evictIds->isNotEmpty()) {
                        KnownDevice::whereIn('id', $evictIds)->delete();
                    }
                }
            }, 3);

            return $rawToken;
        } catch (Throwable $e) {
            Log::warning('KnownDevices issue failed', ['error' => $e->getMessage()]);

            return null;
        }
    }

    /** Delete all known-device rows for $user (e.g. password reset or social link). */
    public static function forgetForUser(User $user): void
    {
        try {
            $ids = KnownDevice::where('user_id', $user->id)->pluck('id');
            if ($ids->isNotEmpty()) {
                KnownDevice::whereIn('id', $ids)->delete();
            }
        } catch (Throwable $e) {
            Log::warning('KnownDevices forget failed', ['error' => $e->getMessage()]);
        }
    }

    private static function isValidToken(string $token): bool
    {
        return preg_match('/\A[0-9a-f]{'.(self::TOKEN_BYTES * 2).'}\z/i', $token) === 1;
    }
}
