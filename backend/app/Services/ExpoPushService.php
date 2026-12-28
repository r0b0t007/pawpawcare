<?php

namespace App\Services;

use App\Models\DeviceToken;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\RequestException;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class ExpoPushService
{
    private const ENDPOINT = 'https://exp.host/--/api/v2/push/send';

    private const CONNECT_TIMEOUT_SECONDS = 5;

    private const TIMEOUT_SECONDS = 10;

    private const MAX_BATCH_SIZE = 100;

    /**
     * Send a batch of Expo push messages. Each message:
     *   ['to' => ExponentPushToken, 'title' => ..., 'body' => ..., 'data' => [...]].
     * Prunes tokens Expo reports as DeviceNotRegistered.
     *
     * @return array raw Expo responses (for logging/inspection)
     */
    public function send(array $messages): array
    {
        $messages = array_values(array_filter($messages, fn ($m) => ! empty($m['to'])));
        if (empty($messages)) {
            return [];
        }

        $responses = [];

        foreach (array_chunk($messages, self::MAX_BATCH_SIZE) as $chunk) {
            try {
                $res = Http::withHeaders([
                    'Accept' => 'application/json',
                    'Content-Type' => 'application/json',
                ])
                    ->connectTimeout(self::CONNECT_TIMEOUT_SECONDS)
                    ->timeout(self::TIMEOUT_SECONDS)
                    ->retry(
                        2,
                        250,
                        fn (\Throwable $e) => $e instanceof ConnectionException
                            || ($e instanceof RequestException && in_array($e->response->status(), [429, 502, 503, 504], true)),
                        throw: false,
                    )
                    ->post(self::ENDPOINT, $chunk);
            } catch (\Throwable $e) {
                Log::warning('Expo push request failed: '.$e->getMessage());

                continue;
            }

            if (! $res->successful()) {
                Log::warning('Expo push returned non-2xx status', [
                    'status' => $res->status(),
                    'batch_size' => count($chunk),
                ]);

                continue;
            }

            $body = $res->json();
            if (is_array($body)) {
                $responses[] = $body;
            }

            $tickets = $res->json('data');
            if (! is_array($tickets)) {
                continue;
            }

            $staleTokens = [];
            foreach ($tickets as $i => $ticket) {
                if (is_array($ticket)
                    && ($ticket['status'] ?? null) === 'error'
                    && ($ticket['details']['error'] ?? null) === 'DeviceNotRegistered') {
                    $token = $chunk[$i]['to'] ?? null;
                    if (is_string($token) && $token !== '') {
                        $staleTokens[] = $token;
                    }
                }
            }

            if ($staleTokens !== []) {
                DeviceToken::whereIn('token', array_values(array_unique($staleTokens)))->delete();
            }
        }

        return $responses;
    }
}
