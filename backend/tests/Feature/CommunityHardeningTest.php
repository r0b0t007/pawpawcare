<?php

namespace Tests\Feature;

use App\Models\Group;
use App\Models\Pet;
use App\Models\Post;
use App\Models\User;
use App\Services\JwtService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Tests\TestCase;

class CommunityHardeningTest extends TestCase
{
    use RefreshDatabase;

    /** @return array{0: User, 1: string} */
    private function user(string $name = 'User'): array
    {
        $u = User::create([
            'name' => $name,
            'email' => 'u'.uniqid().'@example.com',
            'hashed_password' => Hash::make('secret123'),
            'timezone' => 'UTC',
        ]);

        return [$u, JwtService::createAccessToken($u->id)];
    }

    public function test_community_posts_limit_is_clamped_to_100(): void
    {
        [$author, $token] = $this->user('Author');
        $now = now();
        $rows = [];
        for ($i = 0; $i < 105; $i++) {
            $rows[] = [
                'id' => (string) Str::uuid(),
                'author_id' => $author->id,
                'content' => "Post {$i}",
                'created_at' => $now,
                'updated_at' => $now,
            ];
        }
        DB::table('posts')->insert($rows);

        $this->withToken($token)
            ->getJson('/community/posts?limit=99999')
            ->assertOk()
            ->assertJsonCount(100);
    }

    public function test_lost_pets_limit_is_clamped_to_100(): void
    {
        [$owner, $token] = $this->user('Owner');
        $now = now();
        $pets = [];
        $reports = [];
        for ($i = 0; $i < 105; $i++) {
            $petId = (string) Str::uuid();
            $pets[] = [
                'id' => $petId,
                'owner_id' => $owner->id,
                'name' => "Pet {$i}",
                'type' => 'dog',
                'created_at' => $now,
                'updated_at' => $now,
            ];
            $reports[] = [
                'id' => (string) Str::uuid(),
                'pet_id' => $petId,
                'reported_by' => $owner->id,
                'status' => 'active',
                'created_at' => $now,
                'updated_at' => $now,
            ];
        }
        DB::table('pets')->insert($pets);
        DB::table('lost_pet_reports')->insert($reports);

        $this->withToken($token)
            ->getJson('/lost-pets?limit=99999')
            ->assertOk()
            ->assertJsonCount(100);
    }

    public function test_posts_and_groups_preserve_counts_and_flags_without_hydrating_users(): void
    {
        [$alice, $aliceToken] = $this->user('Alice');
        [$bob, $bobToken] = $this->user('Bob');

        $post = Post::create(['author_id' => $alice->id, 'content' => 'Hello community']);
        $post->pawedBy()->attach($bob->id);

        $group = Group::create([
            'name' => 'Local Walkers',
            'description' => 'Weekend park walks',
            'location' => 'Global',
            'icon' => 'paw',
        ]);
        $group->members()->attach($bob->id);

        // List posts uses count + exists subqueries instead of hydrating pawedBy Users.
        DB::flushQueryLog();
        DB::enableQueryLog();
        $aliceFeed = $this->withToken($aliceToken)->getJson('/community/posts')->assertOk()->json();
        $postQueries = DB::getQueryLog();
        DB::disableQueryLog();

        $this->assertCount(1, $aliceFeed);
        $this->assertSame(1, $aliceFeed[0]['paw_count']);
        $this->assertFalse($aliceFeed[0]['pawed_by_me']);
        foreach ($postQueries as $q) {
            $this->assertDoesNotMatchRegularExpression('/inner join ["`]?post_paws["`]?.*select ["`]?users["`]?\.\*/i', $q['query']);
            $this->assertDoesNotMatchRegularExpression('/select ["`]?users["`]?\.\*.*inner join ["`]?post_paws["`]?/i', $q['query']);
        }

        $bobFeed = $this->withToken($bobToken)->getJson('/community/posts')->assertOk()->json();
        $this->assertSame(1, $bobFeed[0]['paw_count']);
        $this->assertTrue($bobFeed[0]['pawed_by_me']);

        // Toggle paw on and off.
        $this->withToken($aliceToken)->postJson("/community/posts/{$post->id}/paw")
            ->assertOk()
            ->assertJsonPath('paw_count', 2)
            ->assertJsonPath('pawed_by_me', true);
        $this->withToken($aliceToken)->postJson("/community/posts/{$post->id}/paw")
            ->assertOk()
            ->assertJsonPath('paw_count', 1)
            ->assertJsonPath('pawed_by_me', false);

        // List groups uses count + exists subqueries instead of hydrating member Users.
        DB::flushQueryLog();
        DB::enableQueryLog();
        $aliceGroups = $this->withToken($aliceToken)->getJson('/community/groups')->assertOk()->json();
        $groupQueries = DB::getQueryLog();
        DB::disableQueryLog();

        $this->assertCount(1, $aliceGroups);
        $this->assertSame(1, $aliceGroups[0]['member_count']);
        $this->assertFalse($aliceGroups[0]['is_member']);
        foreach ($groupQueries as $q) {
            $this->assertDoesNotMatchRegularExpression('/select ["`]?users["`]?\.\*.*inner join ["`]?group_members["`]?/i', $q['query']);
        }

        $bobGroups = $this->withToken($bobToken)->getJson('/community/groups')->assertOk()->json();
        $this->assertSame(1, $bobGroups[0]['member_count']);
        $this->assertTrue($bobGroups[0]['is_member']);

        // Toggle group join/leave.
        $this->withToken($aliceToken)->postJson("/community/groups/{$group->id}/join")
            ->assertOk()
            ->assertJsonPath('member_count', 2)
            ->assertJsonPath('is_member', true);
        $this->withToken($aliceToken)->postJson("/community/groups/{$group->id}/join")
            ->assertOk()
            ->assertJsonPath('member_count', 1)
            ->assertJsonPath('is_member', false);

        // Unpreloaded fallback in Post::toApi and Group::toApi still returns accurate values.
        $freshPost = Post::findOrFail($post->id)->toApi($bob->id);
        $this->assertSame(1, $freshPost['paw_count']);
        $this->assertTrue($freshPost['pawed_by_me']);

        $freshGroup = Group::findOrFail($group->id)->toApi($bob->id);
        $this->assertSame(1, $freshGroup['member_count']);
        $this->assertTrue($freshGroup['is_member']);
    }

    public function test_image_url_fields_reject_urls_longer_than_255_characters(): void
    {
        [$user, $token] = $this->user();
        $pet = Pet::create(['owner_id' => $user->id, 'name' => 'Luna']);

        $prefix = 'https://example.com/';
        $suffix = '.jpg';
        $url255 = $prefix.str_repeat('a', 255 - strlen($prefix) - strlen($suffix)).$suffix;
        $url256 = $prefix.str_repeat('a', 256 - strlen($prefix) - strlen($suffix)).$suffix;
        $this->assertSame(255, strlen($url255));
        $this->assertSame(256, strlen($url256));

        // 256-char URLs rejected across all four VARCHAR(255) image URL endpoints.
        $this->withToken($token)->patchJson('/users/me', ['avatar_url' => $url256])->assertStatus(422);
        $this->withToken($token)->postJson('/pets', ['name' => 'Rex', 'avatar_url' => $url256])->assertStatus(422);
        $this->withToken($token)->patchJson("/pets/{$pet->id}", ['avatar_url' => $url256])->assertStatus(422);
        $this->withToken($token)->postJson('/community/posts', ['content' => 'hi', 'image_url' => $url256])->assertStatus(422);
        $this->withToken($token)->postJson("/pets/{$pet->id}/lost-report", ['photo_url' => $url256])->assertStatus(422);

        // 255-char URLs accepted everywhere.
        $this->withToken($token)->patchJson('/users/me', ['avatar_url' => $url255])->assertOk();
        $this->withToken($token)->postJson('/pets', ['name' => 'Rex', 'avatar_url' => $url255])->assertCreated();
        $this->withToken($token)->patchJson("/pets/{$pet->id}", ['avatar_url' => $url255])->assertOk();
        $this->withToken($token)->postJson('/community/posts', ['content' => 'hi', 'image_url' => $url255])->assertCreated();
        $this->withToken($token)->postJson("/pets/{$pet->id}/lost-report", ['photo_url' => $url255])->assertCreated();
    }
}
