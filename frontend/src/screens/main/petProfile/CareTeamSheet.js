import React from 'react';
import { View, Text, TextInput, Pressable, ActivityIndicator } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, type } from '../../../theme';
import { useTranslation } from '../../../i18n';
import { Button, ConfirmDialog, Sheet } from '../../../components';
import { petProfileStyles as styles } from './petProfileStyles';

const REMOVE_HIT = { top: 8, bottom: 8, left: 8, right: 8 };

export default function CareTeamSheet({
  visible,
  onClose,
  petName,
  user,
  isOwner,
  share,
  shareStatus,
  onRetry,
  inviteEmail,
  onChangeInviteEmail,
  inviteError,
  inviteBusy,
  onInvite,
  onRemoveMember,
  onCancelInvite,
  onLeave,
  teamConfirm,
  onCancelConfirm,
  onAcceptConfirm,
}) {
  const { t } = useTranslation();

  return (
    <Sheet scrollable visible={visible} onClose={onClose} title={t('petProfile.careTeam.title')}>
      {shareStatus === 'loading' && !share ? (
        <ActivityIndicator color={ui.accent} accessibilityLabel={t('common.loading')} style={{ paddingVertical: 20 }} />
      ) : shareStatus === 'error' && !share ? (
        <View style={{ alignItems: 'center', gap: 12, paddingVertical: 12 }}>
          <Text style={styles.errorText}>{t('petProfile.careTeam.loadFailed')}</Text>
          <Button variant="ghost" small label={t('petProfile.careTeam.tryAgain')} onPress={onRetry} />
        </View>
      ) : (
        <>
          {share?.owner && (
            <View style={styles.memberRow}>
              <View style={styles.memberAvatar}>
                <Text style={styles.memberAvatarText} maxFontSizeMultiplier={1.2}>{(share.owner.name || '?')[0].toUpperCase()}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[type.rowTitle, { color: ui.ink }]}>
                  {share.owner.id === user?.id
                    ? t('petProfile.careTeam.memberYou', { name: share.owner.name })
                    : share.owner.name}
                </Text>
                <Text style={[type.secondary, { color: ui.sub }]}>{share.owner.email}</Text>
              </View>
              <View style={styles.roleBadge}>
                <Text style={styles.roleBadgeText}>{t('petProfile.careTeam.owner')}</Text>
              </View>
            </View>
          )}
          {(share?.members || []).map((m) => (
            <View key={m.id} style={styles.memberRow}>
              <View style={styles.memberAvatar}>
                <Text style={styles.memberAvatarText} maxFontSizeMultiplier={1.2}>{(m.name || '?')[0].toUpperCase()}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[type.rowTitle, { color: ui.ink }]}>
                  {m.id === user?.id ? t('petProfile.careTeam.memberYou', { name: m.name }) : m.name}
                </Text>
                <Text style={[type.secondary, { color: ui.sub }]}>{m.email}</Text>
              </View>
              {isOwner ? (
                <Pressable
                  onPress={() => onRemoveMember(m)}
                  hitSlop={REMOVE_HIT}
                  style={styles.iconAction}
                  accessibilityRole="button"
                  accessibilityLabel={t('petProfile.careTeam.removeA11y', { member: m.name || m.email })}
                >
                  <MaterialCommunityIcons name="close" size={18} color={ui.subtle} />
                </Pressable>
              ) : (
                <View style={styles.roleBadge}>
                  <Text style={styles.roleBadgeText}>{t('petProfile.careTeam.coOwner')}</Text>
                </View>
              )}
            </View>
          ))}
          {isOwner && (share?.invites || []).map((inv) => (
            <View key={inv.id} style={styles.memberRow}>
              <View style={[styles.memberAvatar, { backgroundColor: ui.track }]}>
                <MaterialCommunityIcons name="email-outline" size={17} color={ui.sub} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[type.rowTitle, { color: ui.ink }]}>{inv.email}</Text>
                <Text style={[type.secondary, { color: ui.sub }]}>{t('petProfile.careTeam.invitePending')}</Text>
              </View>
              <Pressable
                onPress={() => onCancelInvite(inv)}
                hitSlop={REMOVE_HIT}
                style={styles.iconAction}
                accessibilityRole="button"
                accessibilityLabel={t('petProfile.careTeam.cancelInviteA11y', { email: inv.email })}
              >
                <MaterialCommunityIcons name="close" size={18} color={ui.subtle} />
              </Pressable>
            </View>
          ))}
        </>
      )}

      {isOwner ? (
        <>
          <Text style={styles.sheetHint}>
            {t('petProfile.careTeam.inviteHint', { name: petName })}
          </Text>
          <TextInput
            style={styles.input}
            placeholder={t('petProfile.careTeam.emailPlaceholder')}
            placeholderTextColor={ui.placeholder}
            accessibilityLabel={t('petProfile.careTeam.emailPlaceholder')}
            value={inviteEmail}
            onChangeText={onChangeInviteEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
          />
          {!!inviteError && <Text style={styles.errorText}>{inviteError}</Text>}
          <Button
            label={inviteBusy ? t('petProfile.careTeam.sending') : t('petProfile.careTeam.sendInvite')}
            onPress={onInvite}
            disabled={inviteBusy || !inviteEmail.trim()}
          />
        </>
      ) : (
        <>
          <Text style={styles.sheetHint}>
            {share?.owner
              ? t('petProfile.careTeam.sharedHintBy', { owner: share.owner.name, name: petName })
              : t('petProfile.careTeam.sharedHint', { name: petName })}
          </Text>
          <Pressable
            accessibilityRole="button"
            style={({ pressed }) => [styles.dangerOutlineBtn, pressed && { backgroundColor: ui.dangerPressTint }]}
            onPress={onLeave}
          >
            <MaterialCommunityIcons name="exit-to-app" size={16} color={ui.danger} />
            <Text style={styles.dangerOutlineText}>{t('petProfile.careTeam.leave')}</Text>
          </Pressable>
        </>
      )}

      {/* Nested so iOS keeps it above this sheet's modal. */}
      <ConfirmDialog
        visible={!!teamConfirm}
        title={teamConfirm?.title}
        message={teamConfirm?.message}
        confirmLabel={teamConfirm?.confirmLabel}
        destructive={teamConfirm?.destructive}
        onCancel={onCancelConfirm}
        onConfirm={onAcceptConfirm}
      />
    </Sheet>
  );
}
