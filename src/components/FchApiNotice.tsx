import React from 'react';
import {View, Text, StyleSheet} from 'react-native';
import {useAccountStore} from '../store/account-store';
import {colors, spacing, fontSize} from '../utils/theme';
import {useT} from '../i18n';

const shortId = (id: string) => (id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-6)}` : id);

/**
 * For a watch-only key: the FCH API needs a private key to sign requests and decrypt
 * replies, so says whose key it borrows, or that there is none and why FCH data is missing.
 */
export function FchApiNotice() {
  const t = useT();
  const {keys, activeKeyId, fchApiKeyId} = useAccountStore();
  const active = keys.find(k => k.id === activeKeyId);
  if (!active || active.privateKey) return null;

  const borrowed = fchApiKeyId ? keys.find(k => k.id === fchApiKeyId && k.privateKey) : undefined;
  if (borrowed) {
    return (
      <View style={[styles.box, styles.info]}>
        <Text style={styles.text}>{t('components.fchApiBorrowed', {fid: shortId(borrowed.id)})}</Text>
      </View>
    );
  }
  return (
    <View style={[styles.box, styles.warn]}>
      <Text style={styles.text}>{t('components.fchApiNone')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    borderRadius: 12,
    padding: spacing.md,
    marginBottom: spacing.md,
    borderWidth: 1,
  },
  info: {
    backgroundColor: '#eef5ff',
    borderColor: '#b9d4fb',
  },
  warn: {
    backgroundColor: '#fff4e5',
    borderColor: '#f5c27a',
  },
  text: {
    color: colors.text,
    fontSize: fontSize.sm,
    lineHeight: 20,
  },
});
