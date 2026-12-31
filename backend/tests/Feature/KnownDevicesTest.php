<?php

namespace Tests\Feature;

use App\Mail\PasswordResetCodeMail;
use App\Models\KnownDevice;
use App\Models\RefreshToken;
use App\Models\User;
use App\Services\JwtService;
use App\Support\KnownDevices;
use Firebase\JWT\JWT;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

/**
 * Issue #195: device-bound known-device tokens (OWASP device-cookie pattern).
 */
class KnownDevicesTest extends TestCase
{
    use RefreshDatabase;

    private const GOOGLE_AUD = 'test-google-web-client.apps.googleusercontent.com';

    private const APPLE_AUD = 'com.pawpawcare.app';

    private const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';

    private const APPLE_CERTS = 'https://appleid.apple.com/auth/keys';

    private const CGNAT_IP = '198.51.100.42';

    private function user(string $email = 'owner@example.com', string $password = 'correct-horse'): User
    {
        return User::create([
            'name' => 'Owner',
            'email' => $email,
            'hashed_password' => Hash::make($password),
            'timezone' => 'UTC',
        ]);
    }

    /** Generate an RSA keypair for social-auth token signing: [privatePem, jwk]. */
    private function makeKeyPair(string $kid = 'kd-kid'): array
    {
        $res = openssl_pkey_new([
            'private_key_bits' => 2048,
            'private_key_type' => OPENSSL_KEYTYPE_RSA,
        ]);
        openssl_pkey_export($res, $privatePem);
        $d = openssl_pkey_get_details($res);
        $b64 = fn (string $bin): string => rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');

        return [$privatePem, [
            'kty' => 'RSA',
            'use' => 'sig',
            'alg' => 'RS256',
            'kid' => $kid,
            'n' => $b64($d['rsa']['n']),
            'e' => $b64($d['rsa']['e']),
        ]];
    }

    private function requestBoundCode(string $email, string $ip, ?string $deviceToken = null): array
    {
        Mail::fake();
        $headers = $deviceToken !== null ? [KnownDevices::HEADER => $deviceToken] : [];
        $requestId = $this->withServerVariables(['REMOTE_ADDR' => $ip])
            ->postJson('/auth/forgot-password', ['email' => $email, 'bind' => true], $headers)
            ->assertOk()
            ->json('request_id');

        $code = null;
        Mail::assertSent(PasswordResetCodeMail::class, function (PasswordResetCodeMail $mail) use (&$code) {
            $code = $mail->code;

            return true;
        });

        return [$code, $requestId];
    }

    // ── Issuance & storage invariants ────────────────────────────────────────

    public function test_device_token_is_issued_on_signup_and_login_and_only_sha256_hash_is_stored(): void
    {
        $signup = $this->postJson('/auth/signup', [
            'name' => 'Sam',
            'email' => 'sam@example.com',
            'password' => 'secret123',
        ])->assertCreated()->json();

        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $signup['device_token']);

        $row = KnownDevice::sole();
        $this->assertSame(hash('sha256', $signup['device_token']), $row->token_hash);
        $this->assertNotSame($signup['device_token'], $row->token_hash);
        $this->assertArrayNotHasKey('token_hash', $row->toArray());
        $this->assertArrayNotHasKey('credential_hash', $row->toArray());

        // Logging in from a new device issues a second token; sending the
        // first token on login touches the first row in-place.
        $loginSame = $this->postJson(
            '/auth/login',
            ['email' => 'sam@example.com', 'password' => 'secret123'],
            [KnownDevices::HEADER => $signup['device_token']],
        )->assertOk()->json();
        $this->assertSame($signup['device_token'], $loginSame['device_token']);
        $this->assertSame(1, KnownDevice::count());

        $loginSecond = $this->postJson('/auth/login', ['email' => 'sam@example.com', 'password' => 'secret123'])
            ->assertOk()
            ->json();
        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $loginSecond['device_token']);
        $this->assertNotSame($signup['device_token'], $loginSecond['device_token']);
        $this->assertSame(2, KnownDevice::count());
    }

    public function test_device_token_is_issued_on_google_and_apple_sign_in(): void
    {
        config([
            'services.google.client_id' => self::GOOGLE_AUD,
            'services.apple.bundle_id' => self::APPLE_AUD,
        ]);
        [$privatePem, $jwk] = $this->makeKeyPair();
        Http::fake([
            self::GOOGLE_CERTS => Http::response(['keys' => [$jwk]]),
            self::APPLE_CERTS => Http::response(['keys' => [$jwk]]),
        ]);

        $googleJwt = JWT::encode([
            'iss' => 'https://accounts.google.com',
            'aud' => self::GOOGLE_AUD,
            'sub' => 'g-sub-1',
            'email' => 'google@example.com',
            'email_verified' => true,
            'name' => 'G User',
            'iat' => time(),
            'exp' => time() + 3600,
        ], $privatePem, 'RS256', 'kd-kid');

        $googleRes = $this->postJson('/auth/google', ['id_token' => $googleJwt])
            ->assertOk()
            ->json();
        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $googleRes['device_token']);

        $rawNonce = 'nonce-123';
        $appleJwt = JWT::encode([
            'iss' => 'https://appleid.apple.com',
            'aud' => self::APPLE_AUD,
            'sub' => 'a-sub-1',
            'email' => 'apple@example.com',
            'email_verified' => true,
            'nonce' => hash('sha256', $rawNonce),
            'iat' => time(),
            'exp' => time() + 3600,
        ], $privatePem, 'RS256', 'kd-kid');

        $appleRes = $this->postJson('/auth/apple', [
            'identity_token' => $appleJwt,
            'raw_nonce' => $rawNonce,
            'full_name' => 'A User',
        ])->assertOk()->json();
        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $appleRes['device_token']);
        $this->assertSame(2, KnownDevice::count());
    }

    public function test_logout_preserves_known_devices(): void
    {
        $user = $this->user();
        $tokens = $this->postJson('/auth/login', [
            'email' => $user->email,
            'password' => 'correct-horse',
        ])->assertOk()->json();

        $this->postJson('/auth/logout', ['refresh_token' => $tokens['refresh_token']])
            ->assertNoContent();

        $this->assertNotNull(KnownDevices::match($user, $tokens['device_token']));
    }

    // ── IP change immunity (Wi-Fi -> mobile carrier IP) ──────────────────────

    public function test_owner_with_device_token_survives_ip_change_when_strangers_exhaust_login_forgot_and_reset(): void
    {
        $user = $this->user();

        // Owner originally signed in on home Wi-Fi and stored the device token.
        $deviceToken = $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.5'])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertOk()
            ->json('device_token');

        // Strangers across rotating IPs burn ALL shared per-email budgets:
        // 10 login failures, 5 forgot-password sends, 10 reset attempts.
        for ($i = 1; $i <= 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => "192.0.2.{$i}"])
                ->postJson('/auth/login', ['email' => $user->email, 'password' => "wrong-{$i}"])
                ->assertStatus(401);
        }
        Mail::fake();
        for ($i = 1; $i <= 5; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => "192.0.2.{$i}"])
                ->postJson('/auth/forgot-password', ['email' => $user->email])
                ->assertOk();
        }
        for ($i = 1; $i <= 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => "192.0.2.{$i}"])
                ->postJson('/auth/reset-password', [
                    'email' => $user->email,
                    'code' => '000000',
                    'password' => 'newpassword99',
                ])->assertStatus(400);
        }

        // Verify a caller on a brand-new carrier IP WITHOUT the device token is blocked on all three.
        $carrierIp = '198.51.100.88';
        $this->withServerVariables(['REMOTE_ADDR' => $carrierIp])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertStatus(429);
        $this->withServerVariables(['REMOTE_ADDR' => $carrierIp])
            ->postJson('/auth/forgot-password', ['email' => $user->email])
            ->assertStatus(429);
        $this->withServerVariables(['REMOTE_ADDR' => $carrierIp])
            ->postJson('/auth/reset-password', [
                'email' => $user->email,
                'code' => '000000',
                'password' => 'newpassword99',
            ])->assertStatus(429);

        // Owner on that same brand-new carrier IP WITH X-Device-Token succeeds on all three!
        [$code, $requestId] = $this->requestBoundCode($user->email, $carrierIp, $deviceToken);

        $this->withServerVariables(['REMOTE_ADDR' => $carrierIp])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'], [KnownDevices::HEADER => $deviceToken])
            ->assertOk();

        $resetRes = $this->withServerVariables(['REMOTE_ADDR' => $carrierIp])
            ->postJson('/auth/reset-password', [
                'email' => $user->email,
                'code' => $code,
                'password' => 'newpassword99',
                'request_id' => $requestId,
            ], [KnownDevices::HEADER => $deviceToken])->assertOk()->json();

        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $resetRes['device_token']);
    }

    // ── Same CGNAT IP immunity + per-device bounds ───────────────────────────

    public function test_cgnat_stranger_exhausting_forgot_ip_does_not_block_owner_and_device_caps_at_5_per_hour(): void
    {
        $user = $this->user();
        $deviceToken = $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.5'])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertOk()
            ->json('device_token');

        // Stranger behind the SAME CGNAT IP burns forgot-ip (5/hr) across other emails.
        Mail::fake();
        for ($i = 1; $i <= 5; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
                ->postJson('/auth/forgot-password', ['email' => "stranger{$i}@example.com"])
                ->assertOk();
        }
        $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
            ->postJson('/auth/forgot-password', ['email' => $user->email])
            ->assertStatus(429);

        // Owner on that EXACT same CGNAT IP with X-Device-Token gets their own 5/hr budget...
        for ($i = 1; $i <= 5; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
                ->postJson('/auth/forgot-password', ['email' => $user->email, 'bind' => true], [KnownDevices::HEADER => $deviceToken])
                ->assertOk();
        }
        // ...and is capped on the 6th attempt.
        $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
            ->postJson('/auth/forgot-password', ['email' => $user->email, 'bind' => true], [KnownDevices::HEADER => $deviceToken])
            ->assertStatus(429);
    }

    public function test_cgnat_stranger_exhausting_reset_ip_does_not_block_owner_and_device_caps_at_10_per_hour(): void
    {
        $user = $this->user();
        $deviceToken = $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.5'])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertOk()
            ->json('device_token');

        // Stranger behind the SAME CGNAT IP burns reset-ip (10/hr).
        for ($i = 1; $i <= 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
                ->postJson('/auth/reset-password', [
                    'email' => "stranger{$i}@example.com",
                    'code' => '123456',
                    'password' => 'newpassword99',
                ])->assertStatus(400);
        }
        $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
            ->postJson('/auth/reset-password', [
                'email' => $user->email,
                'code' => '123456',
                'password' => 'newpassword99',
            ])->assertStatus(429);

        // Owner on that EXACT same CGNAT IP with X-Device-Token gets their own 10/hr budget...
        for ($i = 1; $i <= 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
                ->postJson('/auth/reset-password', [
                    'email' => $user->email,
                    'code' => '000000',
                    'password' => 'newpassword99',
                ], [KnownDevices::HEADER => $deviceToken])->assertStatus(400);
        }
        // ...and is capped on the 11th attempt.
        $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
            ->postJson('/auth/reset-password', [
                'email' => $user->email,
                'code' => '000000',
                'password' => 'newpassword99',
            ], [KnownDevices::HEADER => $deviceToken])->assertStatus(429);
    }

    public function test_cgnat_stranger_exhausting_login_ip_does_not_block_owner_and_device_caps_at_10_failures(): void
    {
        $user = $this->user();
        $deviceToken = $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.5'])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertOk()
            ->json('device_token');

        // Stranger behind the SAME CGNAT IP burns login-ip (20/min) AND shared email budget.
        for ($i = 1; $i <= 20; $i++) {
            $email = $i <= 10 ? $user->email : "other{$i}@example.com";
            $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
                ->postJson('/auth/login', ['email' => $email, 'password' => "bad-{$i}"])
                ->assertStatus(401);
        }
        // 21st unknown login on that CGNAT IP is 429'd even for a different account.
        $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
            ->postJson('/auth/login', ['email' => 'fresh@example.com', 'password' => 'x'])
            ->assertStatus(429);

        // Owner on that EXACT same CGNAT IP with X-Device-Token still logs in!
        $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'], [KnownDevices::HEADER => $deviceToken])
            ->assertOk();

        // Owner is still bounded by their own 10-failure / 15-min per-device budget.
        for ($i = 1; $i <= 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
                ->postJson('/auth/login', ['email' => $user->email, 'password' => "typo-{$i}"], [KnownDevices::HEADER => $deviceToken])
                ->assertStatus(401);
        }
        $this->withServerVariables(['REMOTE_ADDR' => self::CGNAT_IP])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'], [KnownDevices::HEADER => $deviceToken])
            ->assertStatus(429);
    }

    // ── Refresh behavior ─────────────────────────────────────────────────────

    public function test_refresh_touches_existing_device_in_place_without_duplicating_or_evicting_other_devices(): void
    {
        $user = $this->user();

        // Sign in from two devices 10 days ago, then return to real time so
        // JWT::decode (which checks iat against real time()) accepts the
        // rotated refresh tokens while we verify expires_at rolls forward.
        $this->travel(-10)->days();
        $phone = $this->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertOk()->json();
        $tablet = $this->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertOk()->json();

        $phoneRowBefore = KnownDevice::where('token_hash', hash('sha256', $phone['device_token']))->firstOrFail();
        $initialExpiry = $phoneRowBefore->expires_at->copy();

        $this->travelBack();

        // Refresh 6 times (> MAX=5) from the phone carrying its device token.
        $refreshToken = $phone['refresh_token'];
        for ($i = 0; $i < 6; $i++) {
            $res = $this->postJson(
                '/auth/refresh',
                ['refresh_token' => $refreshToken],
                [KnownDevices::HEADER => $phone['device_token']],
            )->assertOk()->json();

            $this->assertSame($phone['device_token'], $res['device_token']);
            $refreshToken = $res['refresh_token'];
        }

        // Still exactly 2 rows — tablet was NOT evicted, phone's expiry rolled forward.
        $this->assertSame(2, KnownDevice::where('user_id', $user->id)->count());
        $this->assertNotNull(KnownDevices::match($user, $tablet['device_token']));
        $phoneRowAfter = $phoneRowBefore->fresh();
        $this->assertTrue($phoneRowAfter->expires_at->greaterThan($initialExpiry));
    }

    public function test_refresh_mints_a_device_token_for_an_existing_session_that_had_none(): void
    {
        $user = $this->user();
        [$refresh, $expiresAt] = JwtService::createRefreshToken($user->id);
        RefreshToken::create([
            'user_id' => $user->id,
            'token' => $refresh,
            'expires_at' => $expiresAt,
            'revoked' => false,
        ]);
        $this->assertSame(0, KnownDevice::where('user_id', $user->id)->count());

        $res = $this->postJson('/auth/refresh', ['refresh_token' => $refresh])
            ->assertOk()
            ->json();

        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $res['device_token']);
        $this->assertSame(1, KnownDevice::where('user_id', $user->id)->count());
        $this->assertNotNull(KnownDevices::match($user, $res['device_token']));
    }

    // ── Credential invalidation (password reset & Google/Apple link) ─────────

    public function test_password_reset_invalidates_old_device_tokens_and_returns_one_bound_to_new_password(): void
    {
        $user = $this->user();
        $oldDevice = $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.5'])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertOk()
            ->json('device_token');

        [$code, $requestId] = $this->requestBoundCode($user->email, '198.51.100.20');
        $newDevice = $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.20'])
            ->postJson('/auth/reset-password', [
                'email' => $user->email,
                'code' => $code,
                'password' => 'brand-new-pass',
                'request_id' => $requestId,
            ])->assertOk()->json('device_token');

        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $newDevice);
        $this->assertNotSame($oldDevice, $newDevice);

        $user->refresh();
        $this->assertNull(KnownDevices::match($user, $oldDevice));
        $this->assertNull(KnownDevices::matchForEmail($user->email, $oldDevice));
        $this->assertNotNull(KnownDevices::match($user, $newDevice));
        $this->assertNotNull(KnownDevices::matchForEmail($user->email, $newDevice));

        // Exhaust shared login budget; old device is blocked on a new IP while new device passes.
        for ($i = 1; $i <= 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => "192.0.2.{$i}"])
                ->postJson('/auth/login', ['email' => $user->email, 'password' => "guess-{$i}"])
                ->assertStatus(401);
        }
        $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.77'])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'brand-new-pass'], [KnownDevices::HEADER => $oldDevice])
            ->assertStatus(429);
        $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.77'])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'brand-new-pass'], [KnownDevices::HEADER => $newDevice])
            ->assertOk();
    }

    public function test_google_link_invalidates_old_password_device_tokens_and_issues_a_fresh_one(): void
    {
        config(['services.google.client_id' => self::GOOGLE_AUD]);
        [$privatePem, $jwk] = $this->makeKeyPair();
        Http::fake([self::GOOGLE_CERTS => Http::response(['keys' => [$jwk]])]);

        $user = $this->user('linkme@gmail.com', 'pre-hijack-pass');
        $attackerDevice = $this->postJson('/auth/login', [
            'email' => $user->email,
            'password' => 'pre-hijack-pass',
        ])->assertOk()->json('device_token');

        $googleJwt = JWT::encode([
            'iss' => 'https://accounts.google.com',
            'aud' => self::GOOGLE_AUD,
            'sub' => 'g-link-sub',
            'email' => $user->email,
            'email_verified' => true,
            'name' => 'Real Owner',
            'iat' => time(),
            'exp' => time() + 3600,
        ], $privatePem, 'RS256', 'kd-kid');

        $ownerDevice = $this->postJson('/auth/google', ['id_token' => $googleJwt])
            ->assertOk()
            ->json('device_token');

        $user->refresh();
        $this->assertNull($user->hashed_password);
        $this->assertNull(KnownDevices::match($user, $attackerDevice));
        $this->assertNull(KnownDevices::matchForEmail($user->email, $attackerDevice));
        $this->assertNotNull(KnownDevices::match($user, $ownerDevice));
        $this->assertSame(1, KnownDevice::where('user_id', $user->id)->count());
    }

    public function test_apple_link_invalidates_old_password_device_tokens_and_issues_a_fresh_one(): void
    {
        config(['services.apple.bundle_id' => self::APPLE_AUD]);
        [$privatePem, $jwk] = $this->makeKeyPair();
        Http::fake([self::APPLE_CERTS => Http::response(['keys' => [$jwk]])]);

        $user = $this->user('applelink@example.com', 'pre-hijack-pass');
        $attackerDevice = $this->postJson('/auth/login', [
            'email' => $user->email,
            'password' => 'pre-hijack-pass',
        ])->assertOk()->json('device_token');

        $rawNonce = 'apple-link-nonce';
        $appleJwt = JWT::encode([
            'iss' => 'https://appleid.apple.com',
            'aud' => self::APPLE_AUD,
            'sub' => 'a-link-sub',
            'email' => $user->email,
            'email_verified' => true,
            'nonce' => hash('sha256', $rawNonce),
            'iat' => time(),
            'exp' => time() + 3600,
        ], $privatePem, 'RS256', 'kd-kid');

        $ownerDevice = $this->postJson('/auth/apple', [
            'identity_token' => $appleJwt,
            'raw_nonce' => $rawNonce,
        ])->assertOk()->json('device_token');

        $user->refresh();
        $this->assertNull($user->hashed_password);
        $this->assertNull(KnownDevices::match($user, $attackerDevice));
        $this->assertNotNull(KnownDevices::match($user, $ownerDevice));
        $this->assertSame(1, KnownDevice::where('user_id', $user->id)->count());
    }

    public function test_stale_credential_hash_row_is_rejected_even_if_present_in_db(): void
    {
        $user = $this->user();
        $rawToken = bin2hex(random_bytes(32));
        KnownDevice::create([
            'user_id' => $user->id,
            'token_hash' => hash('sha256', $rawToken),
            'credential_hash' => str_repeat('a', 64),
            'last_used_at' => now(),
            'expires_at' => now()->addDays(90),
        ]);

        $this->assertNull(KnownDevices::match($user, $rawToken));
        $this->assertNull(KnownDevices::matchForEmail($user->email, $rawToken));
    }

    // ── Bogus / malformed / expired / cross-account tokens ───────────────────

    public function test_malformed_unknown_expired_and_other_users_device_tokens_are_ignored(): void
    {
        $victim = $this->user('victim@example.com', 'correct-horse');
        $other = $this->user('other@example.com', 'other-pass');

        $otherToken = $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.10'])
            ->postJson('/auth/login', ['email' => $other->email, 'password' => 'other-pass'])
            ->assertOk()
            ->json('device_token');

        // Expired token for victim.
        $expiredToken = bin2hex(random_bytes(32));
        KnownDevice::create([
            'user_id' => $victim->id,
            'token_hash' => hash('sha256', $expiredToken),
            'credential_hash' => KnownDevices::credential($victim),
            'last_used_at' => now()->subDays(91),
            'expires_at' => now()->subSecond(),
        ]);

        // Malformed headers never pass fromRequest().
        foreach (['', 'not-hex', str_repeat('a', 63), str_repeat('a', 65), str_repeat('g', 64), str_repeat('a', 64)."\n"] as $bad) {
            $req = Request::create('/auth/login', 'POST', [], [], [], ['HTTP_X_DEVICE_TOKEN' => $bad]);
            $this->assertNull(KnownDevices::fromRequest($req));
        }

        // Valid uppercase hex is normalized to lowercase.
        $upper = strtoupper($otherToken);
        $req = Request::create('/auth/login', 'POST', [], [], [], ['HTTP_X_DEVICE_TOKEN' => $upper]);
        $this->assertSame($otherToken, KnownDevices::fromRequest($req));

        // Exhaust victim's shared login + forgot + reset budgets.
        for ($i = 1; $i <= 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => "192.0.2.{$i}"])
                ->postJson('/auth/login', ['email' => $victim->email, 'password' => "bad-{$i}"])
                ->assertStatus(401);
        }
        Mail::fake();
        for ($i = 1; $i <= 5; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => "192.0.2.{$i}"])
                ->postJson('/auth/forgot-password', ['email' => $victim->email])
                ->assertOk();
        }
        for ($i = 1; $i <= 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => "192.0.2.{$i}"])
                ->postJson('/auth/reset-password', [
                    'email' => $victim->email,
                    'code' => '000000',
                    'password' => 'newpassword99',
                ])->assertStatus(400);
        }

        $randomUnknown = bin2hex(random_bytes(32));
        $candidates = ['bogus-header', $randomUnknown, $otherToken, $expiredToken];

        foreach ($candidates as $idx => $token) {
            $ip = '198.51.100.'.(100 + $idx);
            $this->withServerVariables(['REMOTE_ADDR' => $ip])
                ->postJson('/auth/login', ['email' => $victim->email, 'password' => 'correct-horse'], [KnownDevices::HEADER => $token])
                ->assertStatus(429);

            $this->withServerVariables(['REMOTE_ADDR' => $ip])
                ->postJson('/auth/forgot-password', ['email' => $victim->email], [KnownDevices::HEADER => $token])
                ->assertStatus(429);

            $this->withServerVariables(['REMOTE_ADDR' => $ip])
                ->postJson('/auth/reset-password', [
                    'email' => $victim->email,
                    'code' => '000000',
                    'password' => 'newpassword99',
                ], [KnownDevices::HEADER => $token])->assertStatus(429);
        }
    }

    // ── Cap, pruning & account purge ─────────────────────────────────────────

    public function test_max_five_devices_per_user_evicts_least_recently_used(): void
    {
        $user = $this->user();
        $tokens = [];

        for ($i = 0; $i < KnownDevices::MAX; $i++) {
            $this->travel(1)->minutes();
            $tokens[] = KnownDevices::issueOrTouch($user);
        }
        $this->assertSame(KnownDevices::MAX, KnownDevice::where('user_id', $user->id)->count());

        // Touch device 0 so device 1 becomes the least recently used.
        $this->travel(1)->minutes();
        $this->assertSame($tokens[0], KnownDevices::issueOrTouch($user, $tokens[0]));

        // Adding a 6th device evicts device 1, keeping device 0 and 2..5.
        $this->travel(1)->minutes();
        $sixth = KnownDevices::issueOrTouch($user);

        $this->assertSame(KnownDevices::MAX, KnownDevice::where('user_id', $user->id)->count());
        $this->assertNotNull(KnownDevices::match($user, $tokens[0]));
        $this->assertNull(KnownDevices::match($user, $tokens[1]));
        $this->assertNotNull(KnownDevices::match($user, $tokens[2]));
        $this->assertNotNull(KnownDevices::match($user, $tokens[3]));
        $this->assertNotNull(KnownDevices::match($user, $tokens[4]));
        $this->assertNotNull(KnownDevices::match($user, $sixth));
    }

    public function test_auth_prune_tokens_prunes_expired_known_devices_and_keeps_live_ones(): void
    {
        $user = $this->user();
        $live = KnownDevice::create([
            'user_id' => $user->id,
            'token_hash' => hash('sha256', bin2hex(random_bytes(32))),
            'credential_hash' => KnownDevices::credential($user),
            'last_used_at' => now(),
            'expires_at' => now()->addDays(10),
        ]);
        $expired = KnownDevice::create([
            'user_id' => $user->id,
            'token_hash' => hash('sha256', bin2hex(random_bytes(32))),
            'credential_hash' => KnownDevices::credential($user),
            'last_used_at' => now()->subDays(91),
            'expires_at' => now()->subMinute(),
        ]);

        $this->artisan('auth:prune-tokens')
            ->expectsOutputToContain('1 known device(s)')
            ->assertSuccessful();

        $this->assertNotNull(KnownDevice::find($live->id));
        $this->assertNull(KnownDevice::find($expired->id));
    }

    public function test_purging_a_deleted_account_removes_its_known_devices(): void
    {
        $due = $this->user('purge-kd@example.com');
        $other = $this->user('keep-kd@example.com');
        KnownDevices::issueOrTouch($due);
        KnownDevices::issueOrTouch($other);

        $due->forceFill([
            'is_active' => false,
            'deletion_requested_at' => now()->subDays(User::DELETION_GRACE_DAYS + 1),
        ])->save();

        $this->artisan('accounts:purge-deleted')->assertSuccessful();

        $this->assertSame(0, KnownDevice::where('user_id', $due->id)->count());
        $this->assertSame(1, KnownDevice::where('user_id', $other->id)->count());
    }

    // ── Review-driven hardening: account-wide device ceiling & non-string email ──

    public function test_a_stolen_refresh_token_cannot_multiply_login_forgot_or_reset_budgets(): void
    {
        Mail::fake();
        $user = $this->user('ceiling@example.com');
        $login = $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.1'])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertOk();
        $refreshToken = $login->json('refresh_token');
        $firstDevice = $login->json('device_token');

        // Spend the full 10 failed login attempts on the first recognized device.
        for ($i = 0; $i < 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.2'])
                ->postJson('/auth/login', ['email' => $user->email, 'password' => 'wrong'], [KnownDevices::HEADER => $firstDevice])
                ->assertStatus(401);
        }

        // Refresh WITHOUT sending X-Device-Token to mint a second device row.
        $refreshed = $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.3'])
            ->postJson('/auth/refresh', ['refresh_token' => $refreshToken])
            ->assertOk();
        $secondDevice = $refreshed->json('device_token');
        $this->assertNotSame($firstDevice, $secondDevice);

        // The account-wide recognized-device ceiling still blocks further login guesses.
        $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.4'])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'wrong'], [KnownDevices::HEADER => $secondDevice])
            ->assertStatus(429);

        // Same ceiling for forgot-password (5/hr across all recognized devices).
        for ($i = 0; $i < 5; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.5'])
                ->postJson('/auth/forgot-password', ['email' => $user->email, 'bind' => true], [KnownDevices::HEADER => $firstDevice])
                ->assertOk();
        }
        $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.6'])
            ->postJson('/auth/forgot-password', ['email' => $user->email, 'bind' => true], [KnownDevices::HEADER => $secondDevice])
            ->assertStatus(429);

        // Same ceiling for password-reset (10/hr across all recognized devices).
        for ($i = 0; $i < 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.7'])
                ->postJson('/auth/reset-password', [
                    'email' => $user->email,
                    'code' => '000000',
                    'password' => 'newpassword99',
                ], [KnownDevices::HEADER => $firstDevice])
                ->assertStatus(400);
        }
        $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.8'])
            ->postJson('/auth/reset-password', [
                'email' => $user->email,
                'code' => '000000',
                'password' => 'newpassword99',
            ], [KnownDevices::HEADER => $secondDevice])
            ->assertStatus(429);
    }

    public function test_non_string_email_returns_422_and_is_still_throttled(): void
    {
        // Array email must never throw "Array to string conversion" (500)
        // inside any auth rate limiter, and must still count toward the IP limit.
        for ($i = 0; $i < 5; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.41'])
                ->postJson('/auth/forgot-password', ['email' => ['x']])
                ->assertStatus(422);
        }
        $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.41'])
            ->postJson('/auth/forgot-password', ['email' => ['x']])
            ->assertStatus(429);

        for ($i = 0; $i < 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.42'])
                ->postJson('/auth/reset-password', ['email' => ['x'], 'code' => '123456', 'password' => 'newpassword99'])
                ->assertStatus(422);
        }
        $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.42'])
            ->postJson('/auth/reset-password', ['email' => ['x'], 'code' => '123456', 'password' => 'newpassword99'])
            ->assertStatus(429);

        for ($i = 0; $i < 20; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.43'])
                ->postJson('/auth/login', ['email' => ['x'], 'password' => 'secret'])
                ->assertStatus(422);
        }
        $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.43'])
            ->postJson('/auth/login', ['email' => ['x'], 'password' => 'secret'])
            ->assertStatus(429);
    }

    public function test_a_compromised_device_spending_the_device_ceiling_cannot_lock_out_another_device_on_a_known_network(): void
    {
        Mail::fake();
        $user = $this->user('rescue@example.com');
        $homeIp = '203.0.113.55';
        $attackerIp = '198.51.100.99';

        // Owner signs in from home Wi-Fi (records KnownNetworks + Device B).
        $homeDevice = $this->withServerVariables(['REMOTE_ADDR' => $homeIp])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'correct-horse'])
            ->assertOk()
            ->json('device_token');

        // Compromised Device A also has a token for this user (e.g. older session).
        $compromisedDevice = KnownDevices::issueOrTouch($user);

        // Device A exhausts the account-wide recognized-device login, forgot, and reset ceilings from elsewhere.
        for ($i = 0; $i < 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => $attackerIp])
                ->postJson('/auth/login', ['email' => $user->email, 'password' => 'wrong'], [KnownDevices::HEADER => $compromisedDevice])
                ->assertStatus(401);
        }
        $this->withServerVariables(['REMOTE_ADDR' => $attackerIp])
            ->postJson('/auth/login', ['email' => $user->email, 'password' => 'wrong'], [KnownDevices::HEADER => $compromisedDevice])
            ->assertStatus(429);

        for ($i = 0; $i < 5; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => $attackerIp])
                ->postJson('/auth/forgot-password', ['email' => $user->email, 'bind' => true], [KnownDevices::HEADER => $compromisedDevice])
                ->assertOk();
        }
        $this->withServerVariables(['REMOTE_ADDR' => $attackerIp])
            ->postJson('/auth/forgot-password', ['email' => $user->email, 'bind' => true], [KnownDevices::HEADER => $compromisedDevice])
            ->assertStatus(429);

        for ($i = 0; $i < 10; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => $attackerIp])
                ->postJson('/auth/reset-password', ['email' => $user->email, 'code' => '000000', 'password' => 'newpassword99'], [KnownDevices::HEADER => $compromisedDevice])
                ->assertStatus(400);
        }
        $this->withServerVariables(['REMOTE_ADDR' => $attackerIp])
            ->postJson('/auth/reset-password', ['email' => $user->email, 'code' => '000000', 'password' => 'newpassword99'], [KnownDevices::HEADER => $compromisedDevice])
            ->assertStatus(429);

        // Owner's Device B on the known home network still rescues cleanly (forgot + reset evicts Device A!).
        Mail::fake();
        $forgot = $this->withServerVariables(['REMOTE_ADDR' => $homeIp])
            ->postJson('/auth/forgot-password', ['email' => $user->email, 'bind' => true], [KnownDevices::HEADER => $homeDevice])
            ->assertOk();
        $requestId = $forgot->json('request_id');
        $code = null;
        Mail::assertSent(PasswordResetCodeMail::class, function (PasswordResetCodeMail $mail) use (&$code) {
            $code = $mail->code;

            return true;
        });

        $this->withServerVariables(['REMOTE_ADDR' => $homeIp])
            ->postJson('/auth/reset-password', [
                'email' => $user->email,
                'code' => $code,
                'password' => 'brandnewpass123',
                'request_id' => $requestId,
            ], [KnownDevices::HEADER => $homeDevice])
            ->assertOk();

        // Compromised Device A is now permanently invalidated.
        $this->assertNull(KnownDevices::match($user->fresh(), $compromisedDevice));
    }
}
