<?php

namespace Tests\Feature;

use App\Models\Activity;
use App\Models\DeviceToken;
use App\Models\EmailVerificationCode;
use App\Models\Expense;
use App\Models\FavoriteFood;
use App\Models\LostPetReport;
use App\Models\Medication;
use App\Models\MedicationLog;
use App\Models\PasswordResetCode;
use App\Models\Pet;
use App\Models\RefreshToken;
use App\Models\Reminder;
use App\Models\Upload;
use App\Models\User;
use App\Models\Vaccination;
use App\Models\WeightLog;
use App\Services\ExpoPushService;
use App\Services\JwtService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class Phase2BackendScaleTest extends TestCase
{
    use RefreshDatabase;

    /** @return array{0: User, 1: string} */
    private function actingUser(array $attrs = []): array
    {
        $user = User::factory()->create($attrs);

        return [$user, JwtService::createAccessToken($user->id)];
    }

    // ── Bulk hydration: GET /pets?include=... ────────────────────────────────

    public function test_pets_index_without_include_keeps_legacy_shape(): void
    {
        [$owner, $token] = $this->actingUser();
        Pet::create(['owner_id' => $owner->id, 'name' => 'Milo']);

        $res = $this->withToken($token)->getJson('/pets')->assertOk()->json();
        $this->assertCount(1, $res);
        $this->assertArrayNotHasKey('vaccinations', $res[0]);
        $this->assertArrayNotHasKey('medications', $res[0]);
        $this->assertArrayNotHasKey('expenses', $res[0]);
    }

    public function test_pets_index_bulk_hydrates_all_six_resources_in_bounded_queries(): void
    {
        [$owner, $token] = $this->actingUser();
        [$outsider] = $this->actingUser();

        $outsiderPet = Pet::create(['owner_id' => $outsider->id, 'name' => 'Hidden']);
        Vaccination::create(['pet_id' => $outsiderPet->id, 'name' => 'SecretVax', 'due_date' => '2026-01-01']);

        $pets = [];
        foreach (['Milo', 'Luna', 'Bella'] as $name) {
            $p = Pet::create(['owner_id' => $owner->id, 'name' => $name, 'weight_unit' => 'kg']);
            $pets[] = $p;

            // Past-due `upcoming` shot must auto-promote to `overdue` in bulk.
            Vaccination::create([
                'pet_id' => $p->id, 'name' => "{$name} Rabies",
                'due_date' => Carbon::today()->subDays(3)->format('Y-m-d'), 'status' => 'upcoming',
            ]);
            Activity::create(['pet_id' => $p->id, 'name' => 'Walk', 'time_of_day' => 'morning']);
            FavoriteFood::create(['pet_id' => $p->id, 'name' => 'Salmon']);
            $med = Medication::create(['pet_id' => $p->id, 'name' => 'Apoquel', 'active' => true, 'times' => ['08:00']]);
            Medication::create(['pet_id' => $p->id, 'name' => 'Archived', 'active' => false, 'times' => []]);
            MedicationLog::create(['medication_id' => $med->id, 'administered_at' => now()->subHour()]);
            WeightLog::create(['pet_id' => $p->id, 'weight' => 10.5, 'unit' => 'kg', 'logged_at' => '2026-02-01']);
            WeightLog::create(['pet_id' => $p->id, 'weight' => 10.0, 'unit' => 'kg', 'logged_at' => '2026-01-01']);
            Expense::create(['pet_id' => $p->id, 'category' => 'vet', 'amount' => 50, 'incurred_on' => '2026-01-01']);
            Expense::create(['pet_id' => $p->id, 'category' => 'food', 'amount' => 80, 'incurred_on' => '2026-03-01']);
        }

        DB::flushQueryLog();
        DB::enableQueryLog();

        $res = $this->withToken($token)
            ->getJson('/pets?include=vaccinations,activities,foods,medications,weights,expenses,unknown_rel')
            ->assertOk()
            ->json();

        $queries = DB::getQueryLog();
        DB::disableQueryLog();

        $this->assertCount(3, $res);
        // 1 user lookup + 1 pets query + 1 batch overdue update + 6 eager loads <= 12 queries
        // (well below the old 1 + 6*3 = 19 HTTP requests!).
        $this->assertLessThanOrEqual(12, count($queries));

        $milo = collect($res)->firstWhere('name', 'Milo');
        $this->assertNotNull($milo);
        $this->assertArrayNotHasKey('unknown_rel', $milo);
        $this->assertSame('overdue', $milo['vaccinations'][0]['status']);
        $this->assertSame('Walk', $milo['activities'][0]['name']);
        $this->assertSame('Salmon', $milo['foods'][0]['name']);
        // Medications ordered active-first with last_administered_at populated.
        $this->assertSame('Apoquel', $milo['medications'][0]['name']);
        $this->assertNotNull($milo['medications'][0]['last_administered_at']);
        $this->assertSame('Archived', $milo['medications'][1]['name']);
        // Weights chronological asc.
        $this->assertSame(['2026-01-01', '2026-02-01'], array_column($milo['weights'], 'logged_at'));
        // Expenses reverse-chronological desc.
        $this->assertSame(['2026-03-01', '2026-01-01'], array_column($milo['expenses'], 'incurred_on'));
    }

    // ── Vaccination rescheduling: PATCH /pets/{pet}/vaccinations/{vax} ───────

    public function test_rescheduling_overdue_vaccination_updates_status_and_resyncs_reminder(): void
    {
        [$owner, $token] = $this->actingUser();
        [, $outsiderToken] = $this->actingUser();
        $pet = Pet::create(['owner_id' => $owner->id, 'name' => 'Luna']);

        $pastDue = Carbon::today()->subDays(5)->format('Y-m-d');
        $vax = $this->withToken($token)->postJson("/pets/{$pet->id}/vaccinations", [
            'name' => 'Rabies',
            'due_date' => $pastDue,
            'notes' => 'Old note',
        ])->assertCreated()->json();

        // Mark overdue + simulate an already-fired reminder.
        Vaccination::whereKey($vax['id'])->update(['status' => 'overdue']);
        $reminder = Reminder::where('related_type', 'vaccination')->where('related_id', $vax['id'])->firstOrFail();
        $reminder->forceFill(['last_fired_at' => now()->subDays(6), 'next_fire_at' => null])->save();

        // Outsider cannot patch.
        $this->withToken($outsiderToken)
            ->patchJson("/pets/{$pet->id}/vaccinations/{$vax['id']}", ['due_date' => Carbon::today()->addMonth()->format('Y-m-d')])
            ->assertNotFound();

        // Renaming without changing due_date preserves last_fired_at so the spent reminder does not re-fire.
        $this->withToken($token)
            ->patchJson("/pets/{$pet->id}/vaccinations/{$vax['id']}", ['name' => 'Rabies Booster'])
            ->assertOk()
            ->assertJsonPath('name', 'Rabies Booster')
            ->assertJsonPath('status', 'overdue');
        $this->assertNotNull($reminder->fresh()->last_fired_at);

        // Rescheduling into the future resets status to upcoming and re-arms the reminder.
        $futureDue = Carbon::today()->addDays(30)->format('Y-m-d');
        $rescheduled = $this->withToken($token)
            ->patchJson("/pets/{$pet->id}/vaccinations/{$vax['id']}", [
                'due_date' => $futureDue,
                'notes' => null,
            ])
            ->assertOk()
            ->json();

        $this->assertSame($futureDue, $rescheduled['due_date']);
        $this->assertSame('upcoming', $rescheduled['status']);
        $this->assertNull($rescheduled['notes']);

        $rearmed = $reminder->fresh();
        $this->assertTrue($rearmed->enabled);
        $this->assertNull($rearmed->last_fired_at);
        $this->assertNotNull($rearmed->next_fire_at);
    }

    public function test_patching_completed_vaccination_keeps_completed_status_without_rearming_reminder(): void
    {
        [$owner, $token] = $this->actingUser();
        $pet = Pet::create(['owner_id' => $owner->id, 'name' => 'Luna']);

        $vax = $this->withToken($token)->postJson("/pets/{$pet->id}/vaccinations", [
            'name' => 'DHPP',
            'due_date' => Carbon::today()->addDays(10)->format('Y-m-d'),
        ])->assertCreated()->json();

        $this->withToken($token)->patchJson("/pets/{$pet->id}/vaccinations/{$vax['id']}/complete", [])->assertOk();
        $this->assertSame(0, Reminder::where('related_id', $vax['id'])->count());

        $updated = $this->withToken($token)->patchJson("/pets/{$pet->id}/vaccinations/{$vax['id']}", [
            'notes' => 'Given at Happy Paws',
        ])->assertOk()->json();

        $this->assertSame('completed', $updated['status']);
        $this->assertSame('Given at Happy Paws', $updated['notes']);
        $this->assertSame(0, Reminder::where('related_id', $vax['id'])->count());
    }

    // ── ExpoPushService hardening ────────────────────────────────────────────

    public function test_expo_push_service_batches_prunes_stale_tokens_and_survives_non_2xx(): void
    {
        [$user] = $this->actingUser();
        DeviceToken::create(['user_id' => $user->id, 'token' => 'ExponentPushToken[stale-1]', 'platform' => 'ios']);
        DeviceToken::create(['user_id' => $user->id, 'token' => 'ExponentPushToken[good-1]', 'platform' => 'ios']);

        $messages = [];
        for ($i = 0; $i < 100; $i++) {
            $messages[] = ['to' => "ExponentPushToken[batch1-{$i}]", 'title' => 'Hi', 'body' => 'Body'];
        }
        $messages[] = ['to' => 'ExponentPushToken[stale-1]', 'title' => 'Hi', 'body' => 'Body'];
        $messages[] = ['to' => 'ExponentPushToken[good-1]', 'title' => 'Hi', 'body' => 'Body'];

        Http::fake([
            'exp.host/*' => Http::sequence()
                // Chunk 1 fails with non-retryable 400 — logged & skipped, chunk 2 still runs!
                ->push(['errors' => [['message' => 'bad request']]], 400)
                // Chunk 2 succeeds with 1 stale token + 1 ok token.
                ->push(['data' => [
                    ['status' => 'error', 'details' => ['error' => 'DeviceNotRegistered']],
                    ['status' => 'ok', 'id' => 'ticket-1'],
                ]], 200),
        ]);

        $responses = app(ExpoPushService::class)->send($messages);

        $this->assertCount(1, $responses); // Only the 2xx chunk recorded
        $this->assertFalse(DeviceToken::where('token', 'ExponentPushToken[stale-1]')->exists());
        $this->assertTrue(DeviceToken::where('token', 'ExponentPushToken[good-1]')->exists());
    }

    // ── Auth hardening ───────────────────────────────────────────────────────

    public function test_auth_caps_password_length_and_handles_passwordless_login(): void
    {
        $tooLong = str_repeat('a', 129);

        $this->postJson('/auth/signup', ['name' => 'A', 'email' => 'long@example.com', 'password' => $tooLong])
            ->assertStatus(422);

        $this->postJson('/auth/login', ['email' => 'long@example.com', 'password' => $tooLong])
            ->assertStatus(422);

        $this->postJson('/auth/reset-password', ['email' => 'long@example.com', 'code' => '123456', 'password' => $tooLong])
            ->assertStatus(422);

        // Social-only account (hashed_password = null) returns clean 401 on password login.
        User::create([
            'name' => 'Social',
            'email' => 'social@example.com',
            'hashed_password' => null,
            'provider' => 'google',
            'provider_id' => 'g-123',
        ]);
        $this->postJson('/auth/login', ['email' => 'social@example.com', 'password' => 'secret123'])
            ->assertStatus(401);
    }

    // ── LostPetReport orphan upload cleanup ──────────────────────────────────

    public function test_lost_pet_photo_is_cleaned_up_on_replace_and_pet_delete(): void
    {
        Storage::fake('public');
        [$owner, $token] = $this->actingUser();
        $pet = Pet::create(['owner_id' => $owner->id, 'name' => 'Rex']);

        $url1 = $this->withToken($token)->post('/uploads', [
            'file' => UploadedFile::fake()->image('lost1.jpg', 100, 100),
        ])->assertCreated()->json('url');
        $url2 = $this->withToken($token)->post('/uploads', [
            'file' => UploadedFile::fake()->image('lost2.jpg', 100, 100),
        ])->assertCreated()->json('url');

        $path1 = ltrim(str_replace('/storage/', '', $url1), '/');
        $path2 = ltrim(str_replace('/storage/', '', $url2), '/');

        $this->withToken($token)->postJson("/pets/{$pet->id}/lost-report", ['photo_url' => $url1])->assertCreated();
        Storage::disk('public')->assertExists($path1);

        // Replacing photo_url on re-report deletes orphaned photo 1.
        $this->withToken($token)->postJson("/pets/{$pet->id}/lost-report", ['photo_url' => $url2])->assertOk();
        Storage::disk('public')->assertMissing($path1);
        Storage::disk('public')->assertExists($path2);
        $this->assertFalse(Upload::where('path', $path1)->exists());

        // Deleting the pet cascades lost_pet_reports and deletes orphaned photo 2.
        $this->withToken($token)->deleteJson("/pets/{$pet->id}")->assertNoContent();
        Storage::disk('public')->assertMissing($path2);
        $this->assertFalse(Upload::where('path', $path2)->exists());
        $this->assertSame(0, LostPetReport::where('pet_id', $pet->id)->count());
    }

    // ── auth:prune-tokens prunes reset + verification codes too ───────────────

    public function test_prune_tokens_also_prunes_expired_and_old_used_auth_codes(): void
    {
        [$user] = $this->actingUser();

        RefreshToken::create(['user_id' => $user->id, 'token' => 'expired-rt', 'expires_at' => now()->subMinute(), 'revoked' => false]);
        RefreshToken::create(['user_id' => $user->id, 'token' => 'live-rt', 'expires_at' => now()->addDay(), 'revoked' => false]);

        $oldReset = PasswordResetCode::create([
            'user_id' => $user->id, 'code_hash' => Hash::make('111111'), 'expires_at' => now()->subDays(2),
        ]);
        $usedReset = PasswordResetCode::create([
            'user_id' => $user->id, 'code_hash' => Hash::make('222222'), 'expires_at' => now()->addMinutes(10), 'used_at' => now()->subDays(2),
        ]);
        $liveReset = PasswordResetCode::create([
            'user_id' => $user->id, 'code_hash' => Hash::make('333333'), 'expires_at' => now()->addMinutes(20),
        ]);

        $oldVerify = EmailVerificationCode::create([
            'user_id' => $user->id, 'code_hash' => Hash::make('444444'), 'expires_at' => now()->subDays(2),
        ]);
        $liveVerify = EmailVerificationCode::create([
            'user_id' => $user->id, 'code_hash' => Hash::make('555555'), 'expires_at' => now()->addMinutes(20),
        ]);

        $this->artisan('auth:prune-tokens')->assertSuccessful();

        $this->assertFalse(RefreshToken::where('token', 'expired-rt')->exists());
        $this->assertTrue(RefreshToken::where('token', 'live-rt')->exists());
        $this->assertNull(PasswordResetCode::find($oldReset->id));
        $this->assertNull(PasswordResetCode::find($usedReset->id));
        $this->assertNotNull(PasswordResetCode::find($liveReset->id));
        $this->assertNull(EmailVerificationCode::find($oldVerify->id));
        $this->assertNotNull(EmailVerificationCode::find($liveVerify->id));
    }

    // ── UserFactory works with real schema ───────────────────────────────────

    public function test_user_factory_creates_valid_unverified_and_verified_users(): void
    {
        $unverified = User::factory()->create();
        $verified = User::factory()->verified()->create();

        $this->assertTrue($unverified->is_active);
        $this->assertNull($unverified->email_verified_at);
        $this->assertNotNull($verified->email_verified_at);
    }
}
