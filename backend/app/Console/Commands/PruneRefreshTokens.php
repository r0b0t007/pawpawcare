<?php

namespace App\Console\Commands;

use App\Models\EmailVerificationCode;
use App\Models\KnownDevice;
use App\Models\PasswordResetCode;
use App\Models\RefreshToken;
use Illuminate\Console\Command;

class PruneRefreshTokens extends Command
{
    protected $signature = 'auth:prune-tokens';

    protected $description = 'Delete expired/old revoked refresh tokens, expired/used auth codes, and expired known devices.';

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

        $knownDevices = KnownDevice::where('expires_at', '<', now())->delete();

        $this->info("Pruned {$tokens} refresh token(s), {$resetCodes} password reset code(s), {$verifyCodes} email verification code(s), {$knownDevices} known device(s).");

        return self::SUCCESS;
    }
}
