<?php

namespace App\Http\Controllers;

use App\Models\Appointment;
use App\Models\Clinic;
use App\Models\Document;
use App\Models\Expense;
use App\Models\Medication;
use App\Models\Pet;
use App\Models\User;
use App\Models\Vaccination;
use App\Models\WeightLog;
use App\Services\Analytics\ProductAnalytics;
use App\Services\DocumentExtractor;
use App\Services\ReminderScheduler;
use App\Services\Subscriptions\Entitlements;
use App\Support\Uploads;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\HeaderUtils;
use Symfony\Component\HttpFoundation\Response;

class DocumentController extends Controller
{
    /**
     * Items one apply may add per kind (CHW-243): each vaccination and
     * medication creates reminders for everyone sharing the pet. One vet
     * document never lists anywhere near this many.
     */
    public const MAX_APPLY_ITEMS = 50;

    /**
     * Minutes after which a 'pending' extraction is treated as stale (crashed or
     * timed-out PHP worker) and can be reclaimed by a subsequent extract call.
     */
    public const EXTRACTION_STALE_MINUTES = 5;

    public function index(Request $request, string $petId): JsonResponse
    {
        $this->petOr404($request, $petId);

        return response()->json(
            Document::where('pet_id', $petId)
                ->orderByDesc('created_at')
                ->get()
                ->map->toApi()
        );
    }

    /**
     * Upload a record file (PDF or image) together with its metadata in one
     * multipart request, so there's no orphan window between upload and save.
     */
    public function store(Request $request, string $petId): JsonResponse
    {
        // Pets have no ownership transfer, so the owner read here stays valid.
        $ownerId = $this->petOr404($request, $petId)->owner_id;

        $data = $request->validate([
            'file' => 'required|file|mimes:pdf,jpg,jpeg,png,webp|max:10240', // 10 MB
            'title' => 'required|string|min:1|max:150',
            'category' => 'sometimes|in:lab,vaccination,prescription,invoice,imaging,insurance,other',
            'appointment_id' => 'sometimes|nullable|string',
            'clinic_id' => 'sometimes|nullable|string',
        ]);

        // Linked appointment/clinic, if given, must belong to the same pet.
        if (! empty($data['appointment_id'])
            && ! Appointment::where('id', $data['appointment_id'])->where('pet_id', $petId)->exists()) {
            abort(422, __('Appointment not found for this pet'));
        }
        if (! empty($data['clinic_id'])
            && ! Clinic::where('id', $data['clinic_id'])->where('pet_id', $petId)->exists()) {
            abort(422, __('Clinic not found for this pet'));
        }

        $file = $request->file('file');
        $isPdf = $file->getMimeType() === 'application/pdf';
        // A full account is refused before anything is written. PDFs are
        // stored as sent; images are re-encoded (usually smaller), so they
        // wait for the check that counts: after storing, with the stored size.
        Document::abortIfOverQuota($ownerId, $isPdf ? (int) $file->getSize() : 1);

        // Stored on the PRIVATE disk — never web-accessible without a signed URL.
        [$path, $size, $mime] = $isPdf
            ? Uploads::storePrivatePdf($file, 'documents')
            : Uploads::storePrivateImage($file, 'documents');

        try {
            $userId = $request->user()->id;
            $doc = DB::transaction(function () use ($ownerId, $userId, $petId, $data, $path, $size, $mime) {
                // The owner's row lock must be the transaction's first read:
                // MySQL fixes a REPEATABLE READ snapshot at the first plain
                // read, and one taken before the wait would miss the documents
                // of the uploads that held the lock meanwhile. Access is asked
                // again: a co-owner may have been removed while the file stored.
                User::whereKey($ownerId)->lockForUpdate()->first();
                if (! Pet::accessibleBy($userId)->whereKey($petId)->exists()) {
                    abort(404, __('Pet not found'));
                }
                Document::abortIfOverQuota($ownerId, $size);

                return Document::create([
                    'pet_id' => $petId,
                    'appointment_id' => $data['appointment_id'] ?? null,
                    'clinic_id' => $data['clinic_id'] ?? null,
                    'title' => $data['title'],
                    'category' => $data['category'] ?? 'other',
                    'file_path' => $path,
                    // Record the actual stored MIME (e.g. image/jpeg when webp falls back).
                    'mime' => $mime,
                    // Record the actual stored size (images are re-encoded, so it differs).
                    'size_bytes' => $size,
                ]);
            });
        } catch (\Throwable $e) {
            Uploads::deletePrivate($path);
            throw $e;
        }

        return response()->json($doc->toApi(), 201);
    }

    /**
     * Mint a short-lived signed URL for viewing a document. Requires access to the
     * pet (this route is JWT-guarded); the returned URL authorizes the actual file
     * fetch via its signature + expiry, so it works in a browser / external viewer.
     */
    public function url(Request $request, string $petId, string $documentId): JsonResponse
    {
        $this->petOr404($request, $petId);

        $doc = Document::where('id', $documentId)->where('pet_id', $petId)->first();
        if (! $doc) {
            abort(404, __('Document not found'));
        }

        $url = URL::temporarySignedRoute('documents.raw', now()->addMinutes(5), ['document' => $doc->id]);

        return response()->json(['url' => $url]);
    }

    /**
     * Serve the file behind a valid signed URL. This route is NOT JWT-guarded
     * (a browser can't send the token) — the signature, minted only for an
     * authorized user and valid for minutes, is the authorization. On R2 the
     * file never passes through PHP: the browser is sent on to a 5-minute
     * presigned URL for this one object, minted fresh on every visit (so the
     * vet share page's longer-lived links keep working). Presigning is local
     * computation, so a document open costs no R2 round-trip from PHP; a
     * missing object is R2's own 404.
     */
    public function raw(string $documentId): Response
    {
        $doc = Document::find($documentId);
        if (! $doc) {
            abort(404, __('Document not found'));
        }

        $disk = Uploads::privateDisk();
        $name = self::downloadName($doc->title);
        $type = $doc->mime ?: 'application/octet-stream';

        if (Uploads::privateDiskName() === 'local') {
            if (! $disk->exists($doc->file_path)) {
                abort(404, __('Document not found'));
            }

            $headers = [
                'Content-Type' => $type,
                'Cache-Control' => 'private, no-store',
                'Referrer-Policy' => 'no-referrer',
                'X-Content-Type-Options' => 'nosniff',
            ];
            if ($type === 'application/pdf') {
                $headers['Content-Security-Policy'] = 'sandbox';
            }

            return $disk->response($doc->file_path, $name, $headers);
        }

        $url = $disk->temporaryUrl($doc->file_path, now()->addMinutes(5), [
            'ResponseContentType' => $type,
            'ResponseContentDisposition' => HeaderUtils::makeDisposition('inline', $name, self::asciiName($name)),
            // Medical records: no browser or shared-cache copies.
            'ResponseCacheControl' => 'private, no-store',
        ]);

        // no-referrer only covers this hop: the request to R2 doesn't carry the
        // signed API link as its Referer. R2 can't add a Referrer-Policy to the
        // PDF itself; what limits a presigned URL leaking from a link inside the
        // document is its 5-minute lifetime and single-object scope.
        return redirect()->away($url)->withHeaders(['Cache-Control' => 'no-store', 'Referrer-Policy' => 'no-referrer']);
    }

    /** The title as a filename: path separators would make the disposition header throw. */
    private static function downloadName(string $title): string
    {
        $name = trim(str_replace(['/', '\\'], '-', $title));

        return $name !== '' ? $name : 'document';
    }

    private static function asciiName(string $name): string
    {
        $ascii = trim(str_replace('%', '', Str::ascii($name)));

        return $ascii !== '' ? $ascii : 'document';
    }

    /**
     * AI document intake: read the file with Claude and store structured
     * suggestions on the document. Nothing is written to real records here —
     * the user reviews and applies via a separate endpoint. Idempotent: a
     * completed extraction is returned as-is rather than re-running (and
     * re-paying for) the API call.
     */
    public function extract(Request $request, string $petId, string $documentId, DocumentExtractor $extractor, ProductAnalytics $analytics, Entitlements $entitlements): JsonResponse
    {
        $pet = $this->petOr404($request, $petId);

        $doc = Document::where('id', $documentId)->where('pet_id', $petId)->first();
        if (! $doc) {
            abort(404, __('Document not found'));
        }

        if ($doc->extraction_status === 'done' && $doc->extraction) {
            return response()->json($doc->toApi());
        }
        // Capability gate before any tokens or free reads are spent — e.g.
        // OpenAI-compatible providers read images but not PDFs (no rasterization step).
        if (! $extractor->supports($doc)) {
            abort(422, __('The configured AI provider cannot read this document type.'));
        }

        $now = now();
        $staleBefore = $now->copy()->subMinutes(self::EXTRACTION_STALE_MINUTES);
        if ($doc->extraction_status === 'pending' && $doc->updated_at && $doc->updated_at->gte($staleBefore)) {
            abort(409, __('Extraction already in progress'));
        }

        // Plan gate (inert unless PAYWALL_ENABLED + GATE_AI_EXTRACTION): 402
        // upgrade_required. The pet owner's plan covers co-owners; without a
        // plan this uses one of the owner's free monthly reads.
        $usedFreeRead = $entitlements->authorize($request->user(), 'ai_extraction', $pet);

        // Atomic conditional claim before spending AI tokens: prevents concurrent
        // double-extraction races and automatically recovers 'pending' locks left
        // behind by crashed or timed-out workers after 5 minutes.
        $claimed = Document::where('id', $doc->id)
            ->where('pet_id', $petId)
            ->where(function ($q) use ($staleBefore) {
                $q->whereNull('extraction_status')
                    ->orWhereIn('extraction_status', ['none', 'failed'])
                    ->orWhere(function ($stale) use ($staleBefore) {
                        $stale->where('extraction_status', 'pending')
                            ->where(function ($ts) use ($staleBefore) {
                                $ts->whereNull('updated_at')
                                    ->orWhere('updated_at', '<', $staleBefore);
                            });
                    })
                    ->orWhere(function ($emptyDone) {
                        $emptyDone->where('extraction_status', 'done')
                            ->whereNull('extraction');
                    });
            })
            ->update([
                'extraction_status' => 'pending',
                'updated_at' => $now,
            ]);

        if ($claimed === 0) {
            if ($usedFreeRead) {
                $entitlements->refund($request->user(), 'ai_extraction', $pet);
            }
            $fresh = Document::where('id', $doc->id)->where('pet_id', $petId)->first();
            if ($fresh && $fresh->extraction_status === 'done' && $fresh->extraction) {
                return response()->json($fresh->toApi());
            }
            abort(409, __('Extraction already in progress'));
        }

        $doc->refresh();

        $startedAt = hrtime(true);
        $track = fn (string $status) => $analytics->capture($request->user(), 'server_document_extracted', [
            'status' => $status,
            // Mirrors the ExtractionClient binding (unknown values fall back to Anthropic).
            'provider' => config('services.extraction.provider') === 'openai-compatible' ? 'openai-compatible' : 'anthropic',
            'mime_family' => match (true) {
                str_starts_with((string) $doc->mime, 'image/') => 'image',
                $doc->mime === 'application/pdf' => 'pdf',
                default => 'other',
            },
            'duration_ms' => intdiv(hrtime(true) - $startedAt, 1_000_000),
        ]);

        try {
            $extraction = $extractor->extract($doc, $pet);
        } catch (\Throwable $e) {
            Log::warning('Document extraction failed', ['document_id' => $doc->id, 'error' => $e->getMessage()]);
            $doc->forceFill(['extraction_status' => 'failed'])->save();
            if ($usedFreeRead) {
                $entitlements->refund($request->user(), 'ai_extraction', $pet);
            }
            $track('failed');
            abort(502, __('Could not read the document. Please try again.'));
        }

        $doc->forceFill([
            'extraction_status' => 'done',
            'extraction' => $extraction,
            'extracted_at' => now(),
        ])->save();
        $track('done');

        return response()->json($doc->toApi());
    }

    /**
     * Apply a reviewed extraction: create real records from the user's
     * edited, approved subset of the suggestions. Idempotent — re-applying
     * skips anything that already exists (see the per-group dedup rules) —
     * and atomic. `pet_id` always comes from the verified route, never the
     * payload.
     */
    public function applyExtraction(Request $request, string $petId, string $documentId): JsonResponse
    {
        $pet = $this->petOr404($request, $petId);

        $doc = Document::where('id', $documentId)->where('pet_id', $petId)->first();
        if (! $doc) {
            abort(404, __('Document not found'));
        }
        if ($doc->extraction_status !== 'done') {
            abort(409, __('Extract the document before applying'));
        }

        $data = $request->validate([
            'vaccinations' => 'sometimes|array|max:'.self::MAX_APPLY_ITEMS,
            'vaccinations.*.name' => 'required|string|min:1|max:150',
            'vaccinations.*.administered_date' => 'sometimes|nullable|date',
            'vaccinations.*.due_date' => 'sometimes|nullable|date',
            'vaccinations.*.notes' => 'sometimes|nullable|string|max:500',
            'medications' => 'sometimes|array|max:'.self::MAX_APPLY_ITEMS,
            'medications.*.name' => 'required|string|min:1|max:150',
            'medications.*.dosage' => 'sometimes|nullable|string|max:100',
            'medications.*.frequency' => 'sometimes|nullable|in:daily,weekly,monthly,as_needed',
            'medications.*.start_date' => 'sometimes|nullable|date',
            'medications.*.end_date' => 'sometimes|nullable|date',
            'medications.*.notes' => 'sometimes|nullable|string|max:500',
            'weight' => 'sometimes|nullable|array',
            'weight.value' => 'required_with:weight|numeric|min:0.01|max:1000',
            'weight.unit' => 'sometimes|in:kg,lb',
            'weight.date' => 'sometimes|nullable|date|before_or_equal:today',
            'expense' => 'sometimes|nullable|array',
            'expense.amount' => 'required_with:expense|numeric|min:0.01|max:1000000',
            'expense.date' => 'sometimes|nullable|date|before_or_equal:today',
            'expense.notes' => 'sometimes|nullable|string|max:200',
            'clinic' => 'sometimes|nullable|array',
            'clinic.name' => 'required_with:clinic|string|min:1|max:150',
            'clinic.phone' => 'sometimes|nullable|string|max:40',
            'clinic.address' => 'sometimes|nullable|string|max:255',
            'set_title' => 'sometimes|boolean',
            'set_category' => 'sometimes|boolean',
        ]);

        $result = DB::transaction(function () use ($data, $doc, $pet, $petId) {
            // Parallel applies would each count before the others insert.
            Pet::lockForRecordWrites($petId);
            // Counted once under the lock, then kept up to date as items are added.
            $vaccinations = Vaccination::countFor($petId);
            $medicationsWithReminders = Medication::withRemindersCount($petId);
            $applied = [
                'vaccinations' => [], 'medications' => [],
                'weight' => null, 'expense' => null, 'clinic' => null,
                'skipped' => [],
            ];

            // Clinic first, so the document link lands in the same pass.
            if (! empty($data['clinic']['name'])) {
                $clinic = Clinic::firstOrCreate(
                    ['pet_id' => $petId, 'name' => $data['clinic']['name']],
                    ['phone' => $data['clinic']['phone'] ?? null, 'address' => $data['clinic']['address'] ?? null],
                );
                $doc->clinic_id = $clinic->id;
                $applied['clinic'] = $clinic->toApi();
            }

            foreach ($data['vaccinations'] ?? [] as $v) {
                $administered = $v['administered_date'] ?? null;
                // The schema requires a due_date; an administered-only record
                // (no next due on the document) reuses the administered date.
                $due = $v['due_date'] ?? $administered;
                if (! $due) {
                    $applied['skipped'][] = ['type' => 'vaccination', 'name' => $v['name'], 'reason' => 'no date'];

                    continue;
                }

                $base = Vaccination::where('pet_id', $petId)->where('name', $v['name']);
                $dupe = $administered
                    ? (clone $base)->whereDate('administered_date', $administered)->exists()
                    : (clone $base)->whereDate('due_date', $due)->exists();
                if ($dupe) {
                    $applied['skipped'][] = ['type' => 'vaccination', 'name' => $v['name'], 'reason' => 'already exists'];

                    continue;
                }
                if ($vaccinations >= Vaccination::MAX_PER_PET) {
                    $applied['skipped'][] = ['type' => 'vaccination', 'name' => $v['name'], 'reason' => 'limit reached'];

                    continue;
                }

                $vaccinations++;
                $vax = Vaccination::create([
                    'pet_id' => $petId,
                    'name' => $v['name'],
                    'due_date' => $due,
                    'status' => $administered ? 'completed' : 'upcoming',
                    'administered_date' => $administered,
                    'notes' => $v['notes'] ?? null,
                ]);
                // Documents often state the NEXT due date ("next due 2027-05-12")
                // — remind for it. Past-due completed records get no reminder,
                // matching completeVaccination's cancel-on-complete semantics.
                if (Carbon::parse($due)->isFuture()) {
                    ReminderScheduler::syncVaccinationReminder($vax);
                }
                $applied['vaccinations'][] = $vax->toApi();
            }

            foreach ($data['medications'] ?? [] as $m) {
                if (Medication::where('pet_id', $petId)->where('name', $m['name'])->where('active', true)->exists()) {
                    $applied['skipped'][] = ['type' => 'medication', 'name' => $m['name'], 'reason' => 'already exists'];

                    continue;
                }

                $reminds = Medication::makesReminders(true, $m['frequency'] ?? 'daily');
                if ($reminds && $medicationsWithReminders >= Medication::MAX_ACTIVE_PER_PET) {
                    $applied['skipped'][] = ['type' => 'medication', 'name' => $m['name'], 'reason' => 'limit reached'];

                    continue;
                }
                $medicationsWithReminders += $reminds ? 1 : 0;

                $med = Medication::create([
                    'pet_id' => $petId,
                    'name' => $m['name'],
                    'dosage' => $m['dosage'] ?? null,
                    'frequency' => $m['frequency'] ?? 'daily',
                    'times' => ['09:00'], // same default as MedicationController::normalize
                    'start_date' => $m['start_date'] ?? null,
                    'end_date' => $m['end_date'] ?? null,
                    'notes' => $m['notes'] ?? null,
                ]);
                ReminderScheduler::syncMedicationReminder($med);
                $applied['medications'][] = $med->toApi();
            }

            if (! empty($data['weight']['value'])) {
                // History stays in the pet's unit (see PetController::addWeight),
                // so convert when the document used the other one.
                $unit = $data['weight']['unit'] ?? 'kg';
                $petUnit = $pet->weight_unit ?: 'kg';
                $value = round((float) $data['weight']['value'] * match (true) {
                    $unit === $petUnit => 1.0,
                    $unit === 'lb' => 0.453592,
                    default => 2.20462,
                }, 2);
                $date = $data['weight']['date'] ?? Carbon::today()->format('Y-m-d');

                $dupe = WeightLog::where('pet_id', $petId)->whereBetween('logged_at', [
                    Carbon::parse($date)->subDay()->format('Y-m-d'),
                    Carbon::parse($date)->addDay()->format('Y-m-d'),
                ])->exists();
                if ($dupe) {
                    $applied['skipped'][] = ['type' => 'weight', 'reason' => 'an entry within a day already exists'];
                } else {
                    $log = WeightLog::create([
                        'pet_id' => $petId,
                        'weight' => $value,
                        'unit' => $petUnit,
                        'logged_at' => $date,
                        'notes' => 'From document: '.$doc->title,
                    ]);
                    $this->syncCurrentWeight($pet);
                    $applied['weight'] = $log->toApi();
                }
            }

            if (! empty($data['expense']['amount'])) {
                $amount = round((float) $data['expense']['amount'], 2);
                $date = $data['expense']['date'] ?? Carbon::today()->format('Y-m-d');

                if (Expense::where('pet_id', $petId)->where('amount', $amount)->whereDate('incurred_on', $date)->exists()) {
                    $applied['skipped'][] = ['type' => 'expense', 'reason' => 'already exists'];
                } else {
                    $expense = Expense::create([
                        'pet_id' => $petId,
                        'category' => 'vet',
                        'amount' => $amount,
                        'incurred_on' => $date,
                        'notes' => $data['expense']['notes'] ?? 'From document: '.$doc->title,
                    ]);
                    $applied['expense'] = $expense->toApi();
                }
            }

            // Optionally adopt the suggested title/category from the stored
            // extraction (values come from what the model read, not the payload).
            $extraction = $doc->extraction ?? [];
            if (($data['set_title'] ?? false) && ! empty($extraction['suggested_title'])) {
                $doc->title = $extraction['suggested_title'];
            }
            if (($data['set_category'] ?? false) && ! empty($extraction['document_type'])) {
                $doc->category = $extraction['document_type'];
            }
            $extraction['_applied_at'] = now()->toISOString();
            $doc->forceFill(['extraction' => $extraction])->save();
            $applied['document'] = $doc->toApi();

            return $applied;
        });

        return response()->json($result);
    }

    public function destroy(Request $request, string $petId, string $documentId): JsonResponse
    {
        $this->petOr404($request, $petId);

        $doc = Document::where('id', $documentId)->where('pet_id', $petId)->first();
        if (! $doc) {
            abort(404, __('Document not found'));
        }
        $doc->delete(); // model hook removes the stored file

        return response()->json(null, 204);
    }

    /** Mirrors PetController::syncCurrentWeight — keep the pet's headline weight on the latest log. */
    private function syncCurrentWeight(Pet $pet): void
    {
        $latest = WeightLog::where('pet_id', $pet->id)
            ->orderByDesc('logged_at')
            ->orderByDesc('created_at')
            ->first();

        if ($latest) {
            $pet->weight = $latest->weight;
            $pet->weight_unit = $latest->unit;
            $pet->save();
        }
    }

    private function petOr404(Request $request, string $petId): Pet
    {
        $pet = Pet::accessibleBy($request->user()->id)->where('id', $petId)->first();
        if (! $pet) {
            abort(404, __('Pet not found'));
        }

        return $pet;
    }
}
