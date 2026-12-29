<?php

namespace Database\Seeders;

use App\Models\Activity;
use App\Models\Appointment;
use App\Models\CareProfile;
use App\Models\Clinic;
use App\Models\Expense;
use App\Models\FavoriteFood;
use App\Models\Medication;
use App\Models\Pet;
use App\Models\Reminder;
use App\Models\User;
use App\Models\Vaccination;
use App\Models\WeightLog;
use App\Services\ReminderScheduler;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\Hash;

/**
 * Seeds a deterministic, realistic demo account for ephemeral CI E2E runs
 * (mobile-agent-testers). Strictly blocked in production so throwaway
 * credentials can never be created on a live server.
 */
class E2eSeeder extends Seeder
{
    public const EMAIL = 'tester@pawpawcare.test';

    public const PASSWORD = 'PawPawE2E!2026';

    private const ALLOWED_ENVIRONMENTS = ['local', 'testing'];

    public function run(): void
    {
        self::assertAllowedEnvironment();

        $this->call(GroupSeeder::class);

        $user = User::query()->where('email', self::EMAIL)->first();
        if (! $user) {
            $user = new User([
                'name' => 'Alex Rivera',
                'email' => self::EMAIL,
                'hashed_password' => Hash::make(self::PASSWORD),
                'is_active' => true,
                'timezone' => 'UTC',
            ]);
            $user->forceFill([
                'locale' => 'en',
                'email_verified_at' => now(),
            ]);
            $user->save();
        }

        // Idempotent: re-running against the same SQLite DB keeps existing rows.
        if ($user->pets()->exists()) {
            return;
        }

        $today = now()->startOfDay();

        $milo = Pet::create([
            'owner_id' => $user->id,
            'name' => 'Milo',
            'type' => 'dog',
            'breed' => 'Golden Retriever',
            'age' => 4,
            'birthday' => $today->copy()->subYears(4)->format('Y-m-d'),
            'weight' => 28.4,
            'weight_unit' => 'kg',
            'gender' => 'male',
            'microchipped' => true,
            'color' => '#ffddb8',
            'activity_level' => 'High',
        ]);

        // Mix of overdue, upcoming, and completed vaccinations so dashboard
        // alerts, reschedule sheets, and history tabs all have real data.
        Vaccination::create([
            'pet_id' => $milo->id,
            'name' => 'Rabies Booster',
            'due_date' => $today->copy()->subDays(5)->format('Y-m-d'),
            'status' => 'upcoming',
            'notes' => '3-year booster due at Sunny Paws',
        ]);
        Vaccination::create([
            'pet_id' => $milo->id,
            'name' => 'DHPP Annual',
            'due_date' => $today->copy()->addDays(12)->format('Y-m-d'),
            'status' => 'upcoming',
        ]);
        Vaccination::create([
            'pet_id' => $milo->id,
            'name' => 'Bordetella',
            'due_date' => $today->copy()->subMonths(6)->format('Y-m-d'),
            'administered_date' => $today->copy()->subMonths(6)->format('Y-m-d'),
            'status' => 'completed',
        ]);

        Medication::create([
            'pet_id' => $milo->id,
            'name' => 'Heartgard Plus',
            'dosage' => '1 chewable tablet',
            'frequency' => 'monthly',
            'times' => ['08:30'],
            'start_date' => $today->copy()->subMonths(3)->format('Y-m-d'),
            'notes' => 'Give with morning meal',
            'active' => true,
        ]);

        foreach ([
            [$today->copy()->subMonths(2), 27.6],
            [$today->copy()->subMonth(), 28.0],
            [$today->copy()->subDays(3), 28.4],
        ] as [$date, $weight]) {
            WeightLog::create([
                'pet_id' => $milo->id,
                'weight' => $weight,
                'unit' => 'kg',
                'logged_at' => $date->format('Y-m-d'),
            ]);
        }

        Activity::create([
            'pet_id' => $milo->id,
            'name' => 'Morning park walk',
            'duration' => '45 min',
            'time_of_day' => 'Morning',
            'icon' => 'walk',
        ]);

        FavoriteFood::create([
            'pet_id' => $milo->id,
            'name' => 'Salmon & Rice Kibble',
        ]);

        Expense::create([
            'pet_id' => $milo->id,
            'category' => 'vet',
            'amount' => 85.00,
            'incurred_on' => $today->copy()->subDays(10)->format('Y-m-d'),
            'notes' => 'Annual wellness checkup',
        ]);

        $clinic = Clinic::create([
            'pet_id' => $milo->id,
            'name' => 'Sunny Paws Vet Clinic',
            'vet_name' => 'Dr. Claire Martin',
            'phone' => '+1-555-0142',
            'address' => '120 Maple Avenue',
        ]);

        Appointment::create([
            'pet_id' => $milo->id,
            'clinic_id' => $clinic->id,
            'title' => 'Spring Wellness Exam',
            'scheduled_at' => $today->copy()->addDays(7)->setTime(10, 30),
            'status' => 'scheduled',
            'notes' => 'Bring vaccine booklet',
        ]);

        CareProfile::create([
            'pet_id' => $milo->id,
            'feeding' => '1.5 cups dry kibble at 08:00 and 18:00',
            'instructions' => 'Friendly with other dogs; avoid grapes and onions.',
            'emergency_name' => 'Dr. Claire Martin',
            'emergency_phone' => '+1-555-0142',
        ]);

        $reminder = Reminder::create([
            'user_id' => $user->id,
            'pet_id' => $milo->id,
            'type' => 'custom',
            'title' => 'Morning walk & fresh water',
            'body' => 'Check water bowl before heading out',
            'schedule_type' => 'recurring',
            'recurrence' => 'daily',
            'time_of_day' => '08:00',
            'lead_time_days' => 0,
            'timezone' => 'UTC',
            'enabled' => true,
        ]);
        $reminder->next_fire_at = ReminderScheduler::computeNextFireAt($reminder);
        $reminder->save();

        $luna = Pet::create([
            'owner_id' => $user->id,
            'name' => 'Luna',
            'type' => 'cat',
            'breed' => 'Domestic Shorthair',
            'age' => 2,
            'birthday' => $today->copy()->subYears(2)->format('Y-m-d'),
            'weight' => 4.3,
            'weight_unit' => 'kg',
            'gender' => 'female',
            'microchipped' => true,
            'color' => '#c5e7ff',
            'activity_level' => 'Moderate',
        ]);

        Vaccination::create([
            'pet_id' => $luna->id,
            'name' => 'FVRCP Annual',
            'due_date' => $today->copy()->addDays(20)->format('Y-m-d'),
            'status' => 'upcoming',
        ]);

        WeightLog::create([
            'pet_id' => $luna->id,
            'weight' => 4.3,
            'unit' => 'kg',
            'logged_at' => $today->copy()->subDays(4)->format('Y-m-d'),
        ]);

        Activity::create([
            'pet_id' => $luna->id,
            'name' => 'Evening feather play',
            'duration' => '20 min',
            'time_of_day' => 'Evening',
            'icon' => 'paw',
        ]);

        FavoriteFood::create([
            'pet_id' => $luna->id,
            'name' => 'Tuna Pate',
        ]);
    }

    /**
     * Mirror SeedLoadTestUsers::allowedEnvironment():
     * 1. Strict allow-list (`local`, `testing`) rather than a production deny-list.
     * 2. Both runtime `app()->environment()` and `config('app.env')` must match,
     *    closing `--env=local` overrides against a production `.env` / config cache.
     * 3. Outside `testing`, require an explicit `E2E_SEEDING=1` process opt-in.
     */
    private static function assertAllowedEnvironment(): void
    {
        $runtime = (string) app()->environment();
        $configured = (string) config('app.env');

        if (! in_array($runtime, self::ALLOWED_ENVIRONMENTS, true)
            || ! in_array($configured, self::ALLOWED_ENVIRONMENTS, true)) {
            throw new \RuntimeException(
                "E2eSeeder refused to run in APP_ENV={$configured}"
                .($runtime !== $configured ? " (--env={$runtime})" : '')
                .' (allowed: '.implode(', ', self::ALLOWED_ENVIRONMENTS).').'
            );
        }

        if ($configured !== 'testing' && getenv('E2E_SEEDING') !== '1') {
            throw new \RuntimeException('E2eSeeder requires E2E_SEEDING=1 outside the test suite.');
        }
    }
}
