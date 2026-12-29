import React, { useEffect, useState } from 'react';
import { View, Text, TextInput, Pressable, Share, ActivityIndicator, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui } from '../../../theme';
import { fmtDate } from '../../../utils/dates';
import { useTranslation } from '../../../i18n';
import { Button, Card, Chip, ConfirmDialog, showToast } from '../../../components';
import { petProfileStyles as styles } from './petProfileStyles';

const CARE_EXPIRIES = [
  { id: '1d', key: 'd1' },
  { id: '3d', key: 'd3' },
  { id: '7d', key: 'd7' },
  { id: '14d', key: 'd14' },
];

// Caretaker handoff, inline in the Notes segment: edit sitter notes, then
// generate a time-limited read-only link. A failed load locks editing until a
// load succeeds so stale blanks never overwrite real notes.
export default function CareNotesPanel({ petName, onLoad, onSaveNotes, onCreate, onRevoke }) {
  const { t } = useTranslation();
  const { fontScale } = useWindowDimensions();
  const stackButtons = fontScale >= 1.3;
  const [form, setForm] = useState({ feeding: '', instructions: '', emergency_name: '', emergency_phone: '' });
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [expiresIn, setExpiresIn] = useState('7d');
  const [link, setLink] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const load = () => {
    setLoading(true); setLoadFailed(false);
    onLoad()
      .then((p) => {
        if (p) setForm({
          feeding: p.feeding || '', instructions: p.instructions || '',
          emergency_name: p.emergency_name || '', emergency_phone: p.emergency_phone || '',
        });
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const bind = (key) => ({
    value: form[key],
    onChangeText: (v) => { setForm({ ...form, [key]: v }); setSavedOk(false); },
    placeholderTextColor: ui.placeholder,
    editable: !loadFailed && !loading,
  });

  const payload = () => ({
    feeding: form.feeding.trim() || null,
    instructions: form.instructions.trim() || null,
    emergency_name: form.emergency_name.trim() || null,
    emergency_phone: form.emergency_phone.trim() || null,
  });

  const saveNotes = async () => {
    setBusy(true); setError(null);
    try { await onSaveNotes(payload()); setSavedOk(true); showToast(t('petProfile.toast.notesSaved')); }
    catch (e) { setError(e.message || t('petProfile.careNotes.saveFailed')); } finally { setBusy(false); }
  };

  const createAndShare = async () => {
    setBusy(true); setError(null);
    try {
      await onSaveNotes(payload());
      const result = await onCreate(expiresIn);
      setLink(result);
      try { await Share.share({ message: t('petProfile.careNotes.shareMessage', { name: petName, url: result.url }) }); } catch {}
    } catch (e) { setError(e.message || t('petProfile.careNotes.createFailed')); } finally { setBusy(false); }
  };

  const reshare = () => {
    if (link) Share.share({ message: t('petProfile.careNotes.reshareMessage', { name: petName, url: link.url }) }).catch(() => {});
  };

  const revoke = async () => {
    setConfirmRevoke(false);
    setBusy(true); setError(null);
    try { await onRevoke(); setLink(null); showToast(t('petProfile.toast.careLinksRevoked')); }
    catch (e) { setError(e.message || t('petProfile.careNotes.revokeFailed')); } finally { setBusy(false); }
  };

  const expiry = (iso) => (iso ? fmtDate(new Date(iso), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

  return (
    <Card padded style={[styles.block, { padding: 18, gap: 14 }]}>
      <Text style={styles.sheetHint}>
        {t('petProfile.careNotes.hint', { name: petName })}
      </Text>

      {loading ? (
        <ActivityIndicator color={ui.accent} accessibilityLabel={t('common.loading')} style={{ paddingVertical: 24 }} />
      ) : loadFailed ? (
        <View style={{ alignItems: 'center', gap: 12, paddingVertical: 12 }}>
          <Text style={styles.errorText}>{t('petProfile.careNotes.loadFailed')}</Text>
          <Button variant="ghost" small label={t('petProfile.careNotes.tryAgain')} onPress={load} />
        </View>
      ) : (
        <>
          <View>
            <Text style={styles.fieldLabel}>{t('petProfile.careNotes.feeding')}</Text>
            <TextInput
              style={[styles.input, styles.inputArea]}
              multiline
              placeholder={t('petProfile.careNotes.feedingPlaceholder')}
              accessibilityLabel={t('petProfile.careNotes.feeding')}
              {...bind('feeding')}
            />
          </View>
          <View>
            <Text style={styles.fieldLabel}>{t('petProfile.careNotes.instructions')}</Text>
            <TextInput
              style={[styles.input, styles.inputArea]}
              multiline
              placeholder={t('petProfile.careNotes.instructionsPlaceholder')}
              accessibilityLabel={t('petProfile.careNotes.instructions')}
              {...bind('instructions')}
            />
          </View>
          <View style={styles.careWarn}>
            <MaterialCommunityIcons name="shield-alert-outline" size={13} color={ui.subtle} />
            <Text style={styles.careWarnText}>
              {t('petProfile.careNotes.warning')}
            </Text>
          </View>
          <View>
            <Text style={styles.fieldLabel}>{t('petProfile.careNotes.emergencyContact')}</Text>
            <TextInput
              style={styles.input}
              placeholder={t('petProfile.careNotes.emergencyNamePlaceholder')}
              accessibilityLabel={t('petProfile.careNotes.emergencyNamePlaceholder')}
              {...bind('emergency_name')}
            />
            <TextInput
              style={[styles.input, { marginTop: 8 }]}
              placeholder={t('petProfile.careNotes.phonePlaceholder')}
              accessibilityLabel={t('petProfile.careNotes.phonePlaceholder')}
              keyboardType="phone-pad"
              {...bind('emergency_phone')}
            />
          </View>

          {link ? (
            <>
              <View style={styles.linkBox}>
                <MaterialCommunityIcons name="link-variant" size={16} color={ui.accent} />
                <Text style={styles.linkText} numberOfLines={1}>{link.url}</Text>
              </View>
              <Text style={styles.linkExpiry}>{t('petProfile.careNotes.expires', { date: expiry(link.expires_at) })}</Text>
              <Button variant="ghost" label={t('petProfile.careNotes.shareAgain')} onPress={reshare} />
            </>
          ) : (
            <View>
              <Text style={styles.fieldLabel}>{t('petProfile.careNotes.expiresAfter')}</Text>
              <View style={styles.chipWrap}>
                {CARE_EXPIRIES.map((e) => (
                  <Chip
                    accessibilityRole="radio"
                    key={e.id}
                    label={t(`petProfile.careExpiries.${e.key}`)}
                    active={expiresIn === e.id}
                    onPress={() => setExpiresIn(e.id)}
                  />
                ))}
              </View>
            </View>
          )}
          {!!error && <Text style={styles.errorText}>{error}</Text>}
          {savedOk && !link && <Text style={styles.savedText}>{t('petProfile.careNotes.savedCheck')}</Text>}

          {!link && (
            <View style={{ flexDirection: stackButtons ? 'column' : 'row', gap: 10 }}>
              <Button
                variant="ghost"
                label={busy ? '…' : t('petProfile.careNotes.saveNotes')}
                onPress={saveNotes}
                disabled={busy}
                style={!stackButtons && { flex: 1 }}
              />
              <Button
                label={busy ? t('petProfile.careNotes.working') : t('petProfile.careNotes.createShare')}
                onPress={createAndShare}
                disabled={busy}
                style={!stackButtons && { flex: 1 }}
              />
            </View>
          )}
          <Pressable accessibilityRole="button" style={styles.revokeBtn} onPress={() => setConfirmRevoke(true)} disabled={busy}>
            <MaterialCommunityIcons name="link-off" size={15} color={ui.danger} />
            <Text style={styles.revokeText}>{t('petProfile.careNotes.revokeAll')}</Text>
          </Pressable>
        </>
      )}

      <ConfirmDialog
        visible={confirmRevoke}
        title={t('petProfile.confirm.revokeTitle')}
        message={t('petProfile.confirm.revokeCareMessage', { name: petName })}
        confirmLabel={t('petProfile.confirm.revoke')}
        destructive
        onCancel={() => setConfirmRevoke(false)}
        onConfirm={revoke}
      />
    </Card>
  );
}
