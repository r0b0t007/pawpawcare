<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Facades\Lang;

class Group extends Model
{
    use HasUuids;

    protected $keyType = 'string';

    public $incrementing = false;

    const UPDATED_AT = null;

    protected $fillable = ['name', 'description', 'location', 'icon'];

    public function members(): BelongsToMany
    {
        return $this->belongsToMany(User::class, 'group_members', 'group_id', 'user_id');
    }

    public function posts(): HasMany
    {
        return $this->hasMany(Post::class);
    }

    /** Serialize to the public `GroupOut` shape, relative to the current user. */
    public function toApi(string $currentUserId): array
    {
        $memberCount = $this->members_count !== null
            ? (int) $this->members_count
            : ($this->relationLoaded('members') ? $this->members->count() : $this->members()->count());

        $isMember = $this->joined_by_me !== null
            ? (bool) $this->joined_by_me
            : ($this->is_member !== null
                ? (bool) $this->is_member
                : ($this->relationLoaded('members')
                    ? $this->members->contains('id', $currentUserId)
                    : $this->members()->where('users.id', $currentUserId)->exists()));

        return [
            'id' => $this->id,
            'name' => $this->translated('name', $this->name),
            'description' => $this->translated('description', $this->description),
            'location' => $this->location,
            'icon' => $this->icon,
            'member_count' => $memberCount,
            'is_member' => $isMember,
            'created_at' => $this->created_at?->toISOString(),
        ];
    }

    /**
     * A seeded group's name or description in the request language
     * (lang/{locale}/groups.php, by translation_key); the stored text for
     * any group without a key, or a key the lang files don't know.
     */
    private function translated(string $field, ?string $stored): ?string
    {
        if (! $this->translation_key) {
            return $stored;
        }

        $key = 'groups.'.$this->translation_key.'.'.$field;
        $text = Lang::has($key) ? __($key) : null;

        return is_string($text) ? $text : $stored;
    }
}
