<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('vaccinations', function (Blueprint $table) {
            $table->index(['pet_id', 'status', 'due_date'], 'vaccinations_pet_status_due_idx');
        });

        Schema::table('medications', function (Blueprint $table) {
            $table->index(['pet_id', 'active', 'name'], 'medications_pet_active_name_idx');
        });

        Schema::table('medication_logs', function (Blueprint $table) {
            $table->index(['medication_id', 'administered_at'], 'medication_logs_med_admin_idx');
        });

        Schema::table('reminders', function (Blueprint $table) {
            $table->index(['user_id', 'enabled'], 'reminders_user_enabled_idx');
            $table->index(['related_type', 'related_id'], 'reminders_related_idx');
        });

        Schema::table('reminder_deliveries', function (Blueprint $table) {
            $table->index(['status', 'snoozed_until'], 'reminder_deliveries_status_snooze_idx');
        });

        Schema::table('posts', function (Blueprint $table) {
            $table->index('created_at', 'posts_created_at_idx');
            $table->index(['group_id', 'created_at'], 'posts_group_created_at_idx');
        });

        Schema::table('refresh_tokens', function (Blueprint $table) {
            $table->index(['user_id', 'revoked'], 'refresh_tokens_user_revoked_idx');
            $table->index('expires_at', 'refresh_tokens_expires_at_idx');
        });

        Schema::table('password_reset_codes', function (Blueprint $table) {
            $table->index(['user_id', 'expires_at'], 'password_reset_codes_user_expires_idx');
            $table->index('expires_at', 'password_reset_codes_expires_at_idx');
        });

        Schema::table('email_verification_codes', function (Blueprint $table) {
            $table->index(['user_id', 'expires_at'], 'email_verification_codes_user_expires_idx');
            $table->index('expires_at', 'email_verification_codes_expires_at_idx');
        });
    }

    public function down(): void
    {
        Schema::table('email_verification_codes', function (Blueprint $table) {
            $table->dropIndex('email_verification_codes_expires_at_idx');
            $table->dropIndex('email_verification_codes_user_expires_idx');
        });

        Schema::table('password_reset_codes', function (Blueprint $table) {
            $table->dropIndex('password_reset_codes_expires_at_idx');
            $table->dropIndex('password_reset_codes_user_expires_idx');
        });

        Schema::table('refresh_tokens', function (Blueprint $table) {
            $table->dropIndex('refresh_tokens_expires_at_idx');
            $table->dropIndex('refresh_tokens_user_revoked_idx');
        });

        Schema::table('posts', function (Blueprint $table) {
            $table->dropIndex('posts_group_created_at_idx');
            $table->dropIndex('posts_created_at_idx');
        });

        Schema::table('reminder_deliveries', function (Blueprint $table) {
            $table->dropIndex('reminder_deliveries_status_snooze_idx');
        });

        Schema::table('reminders', function (Blueprint $table) {
            $table->dropIndex('reminders_related_idx');
            $table->dropIndex('reminders_user_enabled_idx');
        });

        Schema::table('medication_logs', function (Blueprint $table) {
            $table->dropIndex('medication_logs_med_admin_idx');
        });

        Schema::table('medications', function (Blueprint $table) {
            $table->dropIndex('medications_pet_active_name_idx');
        });

        Schema::table('vaccinations', function (Blueprint $table) {
            $table->dropIndex('vaccinations_pet_status_due_idx');
        });
    }
};
