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
        $this->assertNotNull($milo);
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

    public function test_refuses_to_run_in_production(): void
    {
        $original = $this->app['env'];
        $this->app['env'] = 'production';

        try {
            $this->expectException(\RuntimeException::class);
            $this->expectExceptionMessage('production');
            (new E2eSeeder)->run();
        } finally {
            $this->app['env'] = $original;
        }
    }
}
