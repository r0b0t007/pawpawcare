<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Device-bound recognition tokens (OWASP device-cookie pattern, #195).
        // Only the SHA-256 hash of the raw token is stored, bound to the
        // account's current credential hash so password resets or social links
        // immediately invalidate older device tokens.
        Schema::create('known_devices', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('user_id')->constrained()->cascadeOnDelete();
            $table->string('token_hash', 64)->unique();
            $table->string('credential_hash', 64);
            $table->timestamp('last_used_at');
            $table->timestamp('expires_at')->index();
            $table->timestamps();

            $table->index(['user_id', 'last_used_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('known_devices');
    }
};
