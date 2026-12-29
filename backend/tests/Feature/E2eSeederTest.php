<?php

namespace Tests\Feature;

use App\Models\Group;
use App\Models\Pet;
use App\Models\User;
use Database\Seeders\E2eSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class E2eSeederTest extends TestCase
{
    use RefreshDatabase;

    public function test_seeds_demo_account_and_pets_idempotently(): void
    {
        $this->seed(E2eSeeder::class);
        $this->seed(E2eSeeder::class);

        $this->assertSame(1, User::where('email', E2eSeeder::EMAIL)->count());
        $this->assertSame(2, Pet::count());
        $this->assertGreaterThanOrEqual(5, Group::count());

        $login = $this->postJson('/auth/login', [
            'email' => E2eSeeder::EMAIL,
            'password' => E2eSeeder::PASSWORD,
        ]);
        $login->assertOk();
        $token = $login->json('access_token');
        $this->assertNotEmpty($token);

        $pets = $this->withHeader('Authorization', "Bearer {$token}")
            ->getJson('/pets?include=vaccinations,medications,activities,foods,weights,expenses');
        $pets->assertOk();
        $pets->assertJsonCount(2);

        $milo = collect($pets->json())->firstWhere('name', 'Milo');
        $luna = collect($pets->json())->firstWhere('name', 'Luna');
        $this->assertNotNull($milo);
        $this->assertNotNull($luna);
        $this->assertSame('#ffddb8', $milo['color']);
        $this->assertSame('#c5e7ff', $luna['color']);
        foreach ($pets->json() as $pet) {
            $this->assertMatchesRegularExpression('/^#[0-9a-f]{6}$/i', (string) $pet['color']);
        }
        $this->assertCount(3, $milo['vaccinations']);
        $this->assertCount(1, $milo['medications']);
        $this->assertCount(3, $milo['weights']);
        $this->assertCount(1, $milo['activities']);
        $this->assertCount(1, $milo['foods']);
        $this->assertCount(1, $milo['expenses']);

        $reminders = $this->withHeader('Authorization', "Bearer {$token}")
            ->getJson('/reminders');
        $reminders->assertOk();
        $reminders->assertJsonCount(1);
    }

    public function test_refuses_disallowed_environments_and_env_flag_bypass(): void
    {
        $cases = [
            ['production', 'production'],
            ['local', 'production'], // simulates `--env=local` on a production host
            ['staging', 'staging'],
            ['prod', 'prod'],
        ];

        $originalEnv = $this->app['env'];
        $originalConfig = config('app.env');

        try {
            foreach ($cases as [$runtime, $configured]) {
                $this->app['env'] = $runtime;
                config(['app.env' => $configured]);

                try {
                    (new E2eSeeder)->run();
                    $this->fail("Expected E2eSeeder to refuse runtime={$runtime}, config={$configured}");
                } catch (\RuntimeException $e) {
                    $this->assertStringContainsString('refused to run', $e->getMessage());
                }
            }
        } finally {
            $this->app['env'] = $originalEnv;
            config(['app.env' => $originalConfig]);
        }

        $this->assertSame(0, User::count());
    }

    public function test_local_environment_requires_explicit_e2e_seeding_opt_in(): void
    {
        $originalEnv = $this->app['env'];
        $originalConfig = config('app.env');
        $originalFlag = getenv('E2E_SEEDING');

        try {
            $this->app['env'] = 'local';
            config(['app.env' => 'local']);
            putenv('E2E_SEEDING');

            try {
                (new E2eSeeder)->run();
                $this->fail('Expected E2eSeeder to require E2E_SEEDING=1 in local env');
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString('E2E_SEEDING=1', $e->getMessage());
            }

            $this->assertSame(0, User::count());

            putenv('E2E_SEEDING=1');
            (new E2eSeeder)->run();
            $this->assertSame(1, User::where('email', E2eSeeder::EMAIL)->count());
        } finally {
            $this->app['env'] = $originalEnv;
            config(['app.env' => $originalConfig]);
            if ($originalFlag === false) {
                putenv('E2E_SEEDING');
            } else {
                putenv("E2E_SEEDING={$originalFlag}");
            }
        }
    }
}
