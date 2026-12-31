<?php

namespace App\Models;

use App\Casts\UploadUrl;
use App\Services\Analytics\ProductAnalytics;
use App\Services\Subscriptions\Entitlements;
use App\Support\Uploads;
use Illuminate\Contracts\Auth\Authenticatable as AuthenticatableContract;
use Illuminate\Contracts\Translation\HasLocalePreference;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Facades\App;
use Illuminate\Support\Facades\DB;

class User extends Model implements AuthenticatableContract, HasLocalePreference
{
    use HasFactory, HasUuids;

    /**
     * Days between a deletion request and the permanent purge. Within this
     * window logging back in cancels the deletion (GDPR-style grace period).
     */
    public const DELETION_GRACE_DAYS = 30;

    /**
     * Languages the API speaks (`users.locale`, SetLocale middleware, lang/).
     * The first one is the default and the fallback for anything else.
     */
    public const LOCALES = ['en', 'fr', 'es'];

    /**
     * The locale a new account starts with: the language this request is
     * already answered in (SetLocale, from Accept-Language), so a user who
     * signs up on a French device doesn't flip to English once signed in.
     * The app can still change it via PATCH /users/me or POST /devices.
     */
    public static function requestLocale(): string
    {
        $locale = App::getLocale();

        return in_array($locale, self::LOCALES, true) ? $locale : self::LOCALES[0];
    }

    /**
     * The language to write to this user in when no request is in play:
     * emails, reminder and engagement pushes. Their saved locale, or English
     * for anything unsupported. Laravel's mailer and notifications also pick
     * this up for Mail::to($user).
     */
    public function preferredLocale(): string
    {
        return in_array($this->locale, self::LOCALES, true) ? $this->locale : self::LOCALES[0];
    }

    protected $keyType = 'string';

    public $incrementing = false;

    protected static function booted(): void
    {
        // Delete the old avatar file once it's been replaced or cleared. Runs
        // after the write so this row no longer references the file.
        static::updated(function (User $user) {
            if ($user->wasChanged('avatar_url')) {
                Uploads::deleteIfOrphaned($user->getOriginal('avatar_url'));
            }
        });
    }

    // `locale` is deliberately absent: UserController::update,
    // DeviceController::store and new accounts (requestLocale()) assign it
    // explicitly, always to one of LOCALES.
    protected $fillable = [
        'name', 'email', 'hashed_password', 'avatar_url', 'bio', 'is_active', 'timezone',
        'provider', 'provider_id',
    ];

    protected $hidden = ['hashed_password', 'provider', 'provider_id'];

    protected $casts = [
        'avatar_url' => UploadUrl::class,
        'is_active' => 'boolean',
        // `is_admin` is intentionally NOT fillable: it can only be set via the
        // `user:make-admin` artisan command (forceFill), never over HTTP.
        'is_admin' => 'boolean',
        // Not fillable either — only DELETE /users/me (forceFill) sets it.
        'deletion_requested_at' => 'datetime',
        // Assigned explicitly in UserController::update, not mass-assigned.
        'engagement_pushes_enabled' => 'boolean',
        'analytics_opt_out' => 'boolean',
        // Neither is fillable: bumped by revokeAllSessions() / set by the
        // email-verification, password-reset and social-link flows (forceFill).
        'token_version' => 'integer',
        'email_verified_at' => 'datetime',
    ];

    /**
     * Accounts whose self-deletion grace period has passed. Requiring the
     * account to still be disabled means an active account can never be
     * purged, whatever else sets is_active.
     */
    public function scopeDueForPurge(Builder $query): Builder
    {
        return $query->where('is_active', false)
            ->whereNotNull('deletion_requested_at')
            ->where('deletion_requested_at', '<=', now()->subDays(self::DELETION_GRACE_DAYS));
    }

    /**
     * Cancel a pending self-deletion (the user signed back in or reset their
     * password during the grace period). The single place that reactivates,
     * so every path is tracked the same way.
     *
     * A conditional update, not a save: it only succeeds while the deletion
     * is still pending. If the nightly purge holds this row's lock, the update
     * waits for it and then changes nothing — returns false, and the caller
     * must not treat the account as restored.
     */
    public function cancelPendingDeletion(string $method): bool
    {
        $changed = static::whereKey($this->id)
            ->where('is_active', false)
            ->whereNotNull('deletion_requested_at')
            ->update(['is_active' => true, 'deletion_requested_at' => null]);
        if ($changed !== 1) {
            return false;
        }

        $this->forceFill(['is_active' => true, 'deletion_requested_at' => null])->syncOriginal();
        app(ProductAnalytics::class)->capture($this, 'server_account_reactivated', ['method' => $method]);

        return true;
    }

    /**
     * Kill every credential issued so far: refresh tokens, all outstanding
     * access tokens (via the `ver` claim JwtAuth checks), and push-device
     * bindings. Used whenever control of the account changes hands.
     */
    public function revokeAllSessions(): void
    {
        // DB-side increment: concurrent revocations can't collapse into one.
        $this->increment('token_version');
        RefreshToken::where('user_id', $this->id)->delete();
        $this->deviceTokens()->delete();
    }

    /**
     * Withdraw every grant this account handed out on the pets it owns:
     * pending invites, co-owners (with their reminders for those pets), live
     * share and caretaker links, and who an active lost-pet report sends
     * finders to. Used when the inbox owner takes over an account whose email
     * was never verified (a Google/Apple link or a completed reset): signup
     * doesn't check the address, so the previous holder may have been someone
     * else, planting access to the records the real owner is about to add.
     */
    public function revokeDelegatedAccess(): void
    {
        $petIds = Pet::where('owner_id', $this->id)->pluck('id');

        // Invites first: one accepted after the co-owners went would add one back.
        PetInvite::where('status', 'pending')
            ->where(fn ($q) => $q->where('invited_by', $this->id)->orWhereIn('pet_id', $petIds))
            ->delete();
        DB::table('pet_members')->whereIn('pet_id', $petIds)->delete();
        Reminder::whereIn('pet_id', $petIds)->where('user_id', '!=', $this->id)->delete();
        // A missing token is a revoked link: the next one gets a new token.
        Pet::whereIn('id', $petIds)->update(['share_token' => null, 'care_token' => null]);
        LostPetReport::whereIn('pet_id', $petIds)->where('status', 'active')
            ->update(['reported_by' => $this->id, 'contact_phone' => null]);
    }

    public function hasVerifiedEmail(): bool
    {
        return $this->email_verified_at !== null;
    }

    // ── Authenticatable ──────────────────────────────────────────────────────
    //
    // Implemented by hand rather than via the Authenticatable trait, because
    // that trait assumes a `password` column and a `remember_token` column,
    // and this schema has `hashed_password` and neither remembers nor uses
    // Laravel's session guards (auth is the stateless JwtAuth middleware).
    //
    // This is required, not cosmetic: Laravel's ThrottleRequests calls
    // getAuthIdentifier() on $request->user() to scope numeric rate limits
    // (`throttle:30,1` and friends). Without it every such route 500s, since
    // JwtAuth (an AuthenticatesRequests) runs before throttling.

    public function getAuthIdentifierName(): string
    {
        return 'id';
    }

    public function getAuthIdentifier(): ?string
    {
        return $this->id;
    }

    public function getAuthPasswordName(): string
    {
        return 'hashed_password';
    }

    /** Null for Google/Apple-only accounts: never fake an empty password. */
    public function getAuthPassword(): ?string
    {
        return $this->hashed_password;
    }

    /** Stateless JWT auth: there is no remember-me token and no column for one. */
    public function getRememberToken(): ?string
    {
        return null;
    }

    public function setRememberToken($value): void
    {
        // no-op
    }

    public function getRememberTokenName(): ?string
    {
        return null;
    }

    // ── Relations ────────────────────────────────────────────────────────────

    public function pets(): HasMany
    {
        return $this->hasMany(Pet::class, 'owner_id');
    }

    /** Pets this user co-owns (shared with them), excluding ones they own. */
    public function memberPets(): BelongsToMany
    {
        return $this->belongsToMany(Pet::class, 'pet_members')
            ->withPivot('role', 'created_at');
    }

    public function posts(): HasMany
    {
        return $this->hasMany(Post::class, 'author_id');
    }

    public function pawedPosts(): BelongsToMany
    {
        return $this->belongsToMany(Post::class, 'post_paws', 'user_id', 'post_id');
    }

    public function groups(): BelongsToMany
    {
        return $this->belongsToMany(Group::class, 'group_members', 'user_id', 'group_id');
    }

    public function deviceTokens(): HasMany
    {
        return $this->hasMany(DeviceToken::class);
    }

    public function knownDevices(): HasMany
    {
        return $this->hasMany(KnownDevice::class);
    }

    public function reminders(): HasMany
    {
        return $this->hasMany(Reminder::class);
    }

    /** Serialize to the public `UserOut` shape. */
    public function toApi(): array
    {
        return [
            'id' => $this->id,
            'name' => $this->name,
            'email' => $this->email,
            'avatar_url' => $this->avatar_url,
            'bio' => $this->bio,
            'created_at' => $this->created_at?->toISOString(),
        ];
    }

    /**
     * The /users/me shape: toApi() plus owner-only fields. `is_admin` lives
     * here — NOT in toApi() — so moderator status is disclosed only to the
     * account owner, never through endpoints that serialize other users
     * (e.g. the pet-sharing members list).
     */
    public function toSelfApi(): array
    {
        $entitlements = app(Entitlements::class);

        return array_merge($this->toApi(), [
            'is_admin' => (bool) $this->is_admin,
            'engagement_pushes_enabled' => (bool) $this->engagement_pushes_enabled,
            'analytics_opt_out' => (bool) $this->analytics_opt_out,
            'locale' => $this->locale ?? self::LOCALES[0],
            'email_verified' => $this->hasVerifiedEmail(),
            // Subscription state + server-side switches (paywall, visibility,
            // which features would ask this user to upgrade).
            'plan' => $entitlements->snapshot($this),
            'features' => $entitlements->features($this),
        ]);
    }
}
