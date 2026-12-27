<?php

namespace App\Console\Commands;

use App\Models\EmailVerificationCode;
use App\Models\PasswordResetCode;
use App\Models\RefreshToken;
use Illuminate\Console\Command;

class PruneRefreshTokens extends Command
{
    protected $signature = 'auth:prune-tokens';

    protected $description = 'Delete expired/old revoked refresh tokens and expired/used auth codes.';

    public function handle(): int
    {
        $cutoff = now()->subDay();

        $tokens = RefreshToken::where('expires_at', '<', now())
            ->orWhere(function ($q) {
                $q->where('revoked', true)->where('created_at', '<', now()->subDays(7));
            })
            ->delete();

        $resetCodes = PasswordResetCode::where('expires_at', '<', $cutoff)
            ->orWhere(fn ($q) => $q->whereNotNull('used_at')->where('used_at', '<', $cutoff))
            ->delete();

        $verifyCodes = EmailVerificationCode::where('expires_at', '<', $cutoff)
            ->orWhere(fn ($q) => $q->whereNotNull('used_at')->where('used_at', '<', $cutoff))
            ->delete();

        $this->info("Pruned {$tokens} refresh token(s), {$resetCodes} password reset code(s), {$verifyCodes} email verification code(s).");

        return self::SUCCESS;
    }
}
