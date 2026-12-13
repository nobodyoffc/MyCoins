import React, {useEffect, useState} from 'react';
import {Modal, View, Text, TouchableOpacity, StyleSheet, ScrollView, Alert} from 'react-native';
import {copyText} from '../utils/clipboard';
import QRCode from 'react-native-qrcode-svg';
import {colors, spacing, fontSize} from '../utils/theme';
import {useT} from '../i18n';

interface SafeSignModalProps {
  visible: boolean;
  /** The unsigned request, as one or more QR texts Safe joins in order. */
  chunks: string[];
  /** The whole unsigned request, for copying as text. */
  text: string;
  /** Signed parts scanned so far. */
  scannedParts: number;
  /** The last problem with what was scanned or pasted, or with the broadcast. */
  error?: string | null;
  color: string;
  onScanSigned: () => void;
  onPasteSigned: () => void;
  onClose: () => void;
}

/**
 * Shows a watch-only send as QR for Safe to sign offline, then hands over to the
 * scanner for Safe's signed TX.
 */
export function SafeSignModal({visible, chunks, text, scannedParts, error, color, onScanSigned, onPasteSigned, onClose}: SafeSignModalProps) {
  const t = useT();
  const [page, setPage] = useState(0);

  useEffect(() => {
    if (visible) setPage(0);
  }, [visible, chunks]);

  const total = chunks.length;
  const current = chunks[Math.min(page, total - 1)] ?? '';

  const copyRequest = async () => {
    if (await copyText(text)) Alert.alert(t('common.copied'), t('send.safeCopied'));
    else Alert.alert(t('send.safeCopyFailed'));
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>{t('send.safeSign')}</Text>
          <Text style={styles.step}>{total > 1 ? t('send.safeStep1Many') : t('send.safeStep1')}</Text>

          <View style={styles.qrBox}>
            {current ? <QRCode value={current} size={280} ecl="L" backgroundColor="white" /> : null}
          </View>

          {total > 1 && (
            <View style={styles.pager}>
              <TouchableOpacity disabled={page === 0} onPress={() => setPage(p => p - 1)}>
                <Text style={[styles.pagerButton, {color}, page === 0 && styles.disabled]}>{t('send.safePrev')}</Text>
              </TouchableOpacity>
              <Text style={styles.pagerText}>{t('send.safeCode', {n: page + 1, total})}</Text>
              <TouchableOpacity disabled={page >= total - 1} onPress={() => setPage(p => p + 1)}>
                <Text style={[styles.pagerButton, {color}, page >= total - 1 && styles.disabled]}>
                  {t('send.safeNext')}
                </Text>
              </TouchableOpacity>
            </View>
          )}

          <TouchableOpacity style={[styles.copyButton, {borderColor: color}]} onPress={copyRequest}>
            <Text style={[styles.copyText, {color}]}>{t('send.safeCopy')}</Text>
          </TouchableOpacity>

          <Text style={styles.step}>{t('send.safeStep2')}</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {scannedParts > 0 && !error && (
            <Text style={styles.progress}>{t('send.safeScannedParts', {n: scannedParts})}</Text>
          )}

          <TouchableOpacity style={[styles.button, {backgroundColor: color}]} onPress={onScanSigned}>
            <Text style={styles.buttonText}>{t('send.safeScanSigned')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.copyButton, styles.pasteButton, {borderColor: color}]} onPress={onPasteSigned}>
            <Text style={[styles.copyText, {color}]}>{t('send.safePasteSigned')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.cancel} onPress={onClose}>
            <Text style={styles.cancelText}>{t('common.cancel')}</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  content: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: spacing.lg,
    alignItems: 'center',
  },
  title: {
    fontSize: fontSize.xl,
    fontWeight: 'bold',
    color: colors.text,
    marginBottom: spacing.md,
  },
  step: {
    fontSize: fontSize.md,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.md,
  },
  qrBox: {
    backgroundColor: 'white',
    padding: spacing.md,
    borderRadius: 12,
    marginBottom: spacing.md,
  },
  error: {
    color: colors.error,
    fontSize: fontSize.md,
    textAlign: 'center',
    marginBottom: spacing.md,
  },
  copyButton: {
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md,
  },
  pasteButton: {
    alignSelf: 'stretch',
    alignItems: 'center',
    marginTop: spacing.sm,
    marginBottom: 0,
  },
  copyText: {
    fontSize: fontSize.md,
    fontWeight: '600',
  },
  pager: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    alignSelf: 'stretch',
    marginBottom: spacing.md,
  },
  pagerButton: {
    fontSize: fontSize.md,
    fontWeight: '600',
    padding: spacing.sm,
  },
  pagerText: {
    fontSize: fontSize.md,
    color: colors.text,
  },
  disabled: {
    opacity: 0.3,
  },
  progress: {
    fontSize: fontSize.md,
    color: colors.text,
    fontWeight: '600',
    marginBottom: spacing.md,
  },
  button: {
    borderRadius: 12,
    padding: spacing.md,
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  buttonText: {
    color: colors.white,
    fontSize: fontSize.lg,
    fontWeight: '600',
  },
  cancel: {
    padding: spacing.md,
  },
  cancelText: {
    color: colors.primary,
    fontSize: fontSize.md,
    fontWeight: '600',
  },
});
