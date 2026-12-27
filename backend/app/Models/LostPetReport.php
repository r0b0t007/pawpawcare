<?php

namespace App\Models;

use App\Casts\UploadUrl;
use App\Support\Uploads;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class LostPetReport extends Model
{
    use HasUuids;

    protected $keyType = 'string';

    public $incrementing = false;

    protected $fillable = [
        'pet_id', 'reported_by', 'post_id', 'status',
        'last_seen_location', 'last_seen_at', 'latitude', 'longitude',
        'description', 'contact_phone', 'photo_url', 'resolution_note', 'resolved_at',
    ];

    protected $casts = [
        'photo_url' => UploadUrl::class,
        'last_seen_at' => 'datetime',
        'resolved_at' => 'datetime',
        'latitude' => 'float',
        'longitude' => 'float',
    ];

    protected static function booted(): void
    {
        // Delete the old photo file once it's been replaced or cleared. Runs
        // after the write so this row no longer references the file.
        static::updated(function (LostPetReport $report) {
            if ($report->wasChanged('photo_url')) {
                Uploads::deleteIfOrphaned($report->getOriginal('photo_url'));
            }
        });

        // Defensive: an explicit report delete also removes its broadcast post.
        static::deleting(function (LostPetReport $report) {
            if ($report->post_id) {
                Post::where('id', $report->post_id)->delete();
            }
        });

        static::deleted(fn (LostPetReport $report) => Uploads::deleteIfOrphaned($report->photo_url));
    }

    public function pet(): BelongsTo
    {
        return $this->belongsTo(Pet::class);
    }

    public function reporter(): BelongsTo
    {
        return $this->belongsTo(User::class, 'reported_by');
    }

    public function post(): BelongsTo
    {
        return $this->belongsTo(Post::class);
    }

    /** Serialize to the public lost-pet shape (includes pet + reporter context). */
    public function toApi(): array
    {
        return [
            'id' => $this->id,
            'pet_id' => $this->pet_id,
            'status' => $this->status,
            'pet_name' => $this->pet?->name,
            'pet_type' => $this->pet?->type,
            'pet_color' => $this->pet?->color,
            'pet_avatar' => $this->pet?->avatar_url,
            'reporter_name' => $this->reporter?->name,
            'reported_by' => $this->reported_by,
            'last_seen_location' => $this->last_seen_location,
            'last_seen_at' => $this->last_seen_at?->toISOString(),
            'latitude' => $this->latitude,
            'longitude' => $this->longitude,
            'description' => $this->description,
            'contact_phone' => $this->contact_phone,
            'photo_url' => $this->photo_url,
            'resolution_note' => $this->resolution_note,
            'resolved_at' => $this->resolved_at?->toISOString(),
            'created_at' => $this->created_at?->toISOString(),
        ];
    }
}
