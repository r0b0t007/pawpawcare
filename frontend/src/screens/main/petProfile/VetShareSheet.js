import React, { useState } from 'react';
import { View, Text, Pressable, Share, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui } from '../../../theme';
import { fmtDate } from '../../../utils/dates';
import { useTranslation } from '../../../i18n';
import { Button, Chip, ConfirmDialog, Sheet, showToast } from '../../../components';
import { petProfileStyles as styles } from './petProfileStyles';

const VET_EXPIRIES = [
  { id: '1h', key: 'h1' },
  { id: '24h', key: 'h24' },
  { id: '7d', key: 'd7' },
];

// Generate a vet share link, hand it to the OS share sheet, and offer to
// revoke all outstanding links. The link itself is never persisted client-side
// — it's shared straight from the create response.
export default function VetShareSheet({ visible, petName, onClose, onCreate, onRevoke }) {
  const { t } = useTranslation();
  const { fontScale } = useWindowDimensions();
  const stackButtons = fontScale >= 1.3;
  const [expiresIn, setExpiresIn] = useState('24h');
  const [link, setLink] = useState(null); // { url, expires_at }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const reset = () => { setExpiresIn('24h'); setLink(null); setError(null); setBusy(false); };
  const close = () => { reset(); onClose(); };

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const result = await onCreate(expiresIn);
      setLink(result);
      try {
        await Share.share({
          message: t('petProfile.vetShare.shareMessage', { name: petName, url: result.url }),
        });
      } catch { /* user dismissed the share sheet — link is still shown below */ }
    } catch (e) {
      setError(e.message || t('petProfile.vetShare.createFailed'));
    } finally { setBusy(false); }
  };

  const reshare = () => {
    if (link) Share.share({ message: t('petProfile.vetShare.reshareMessage', { name: petName, url: link.url }) }).catch(() => {});
  };

  const revoke = async () => {
    setConfirmRevoke(false);
    setBusy(true); setError(null);
    try { await onRevoke(); setLink(null); showToast(t('petProfile.toast.shareLinksRevoked')); }
    catch (e) { setError(e.message || t('petProfile.vetShare.revokeFailed')); }
    finally { setBusy(false); }
  };

  const expiry = (iso) => {
    if (!iso) return '';
    return fmtDate(new Date(iso), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  };

  return (
    <Sheet scrollable visible={visible} onClose={close} title={t('petProfile.vetShare.title')}>
      <Text style={styles.sheetHint}>
        {t('petProfile.vetShare.hint', { name: petName })}
      </Text>

      {!link ? (
        <>
          <View>
            <Text style={styles.fieldLabel}>{t('petProfile.vetShare.expiresAfter')}</Text>
            <View style={styles.chipWrap}>
              {VET_EXPIRIES.map((e) => (
                <Chip
                  accessibilityRole="radio"
                  key={e.id}
                  label={t(`petProfile.vetExpiries.${e.key}`)}
                  active={expiresIn === e.id}
                  onPress={() => setExpiresIn(e.id)}
                />
              ))}
            </View>
          </View>
          {!!error && <Text style={styles.errorText}>{error}</Text>}
          <Button
            label={busy ? t('petProfile.vetShare.creating') : t('petProfile.vetShare.createShare')}
            onPress={create}
            disabled={busy}
          />
        </>
      ) : (
        <>
          <View style={styles.linkBox}>
            <MaterialCommunityIcons name="link-variant" size={16} color={ui.accent} />
            <Text style={styles.linkText} numberOfLines={1}>{link.url}</Text>
          </View>
          <Text style={styles.linkExpiry}>{t('petProfile.vetShare.expires', { date: expiry(link.expires_at) })}</Text>
          {!!error && <Text style={styles.errorText}>{error}</Text>}
          <View style={{ flexDirection: stackButtons ? 'column' : 'row', gap: 10 }}>
            <Button variant="ghost" label={t('petProfile.vetShare.shareAgain')} onPress={reshare} style={!stackButtons && { flex: 1 }} />
            <Button label={t('petProfile.vetShare.done')} onPress={close} style={!stackButtons && { flex: 1 }} />
          </View>
        </>
      )}

      <Pressable accessibilityRole="button" style={styles.revokeBtn} onPress={() => setConfirmRevoke(true)} disabled={busy}>
        <MaterialCommunityIcons name="link-off" size={15} color={ui.danger} />
        <Text style={styles.revokeText}>{t('petProfile.vetShare.revokeAll')}</Text>
      </Pressable>

      <ConfirmDialog
        visible={confirmRevoke}
        title={t('petProfile.confirm.revokeTitle')}
        message={t('petProfile.confirm.revokeShareMessage', { name: petName })}
        confirmLabel={t('petProfile.confirm.revoke')}
        destructive
        onCancel={() => setConfirmRevoke(false)}
        onConfirm={revoke}
      />
    </Sheet>
  );
}
