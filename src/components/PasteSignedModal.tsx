import React, {useEffect, useState} from 'react';
import {AppState, Modal, View, Text, TextInput, TouchableOpacity, StyleSheet} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {colors, spacing, fontSize} from '../utils/theme';
import {useT} from '../i18n';

interface PasteSignedModalProps {
  visible: boolean;
  color: string;
  /** Called with hex text (whitespace removed); the caller checks it against the request. */
  onSubmit: (hex: string) => void;
  onClose: () => void;
  /** 'payout': a dealer payout request (JSON) instead of a signed TX; submitted trimmed. */
  kind?: 'signed' | 'payout' | 'broadcast';
}

const clean = (s: string) => s.replace(/\s+/g, '');
const isHex = (s: string) => s.length > 0 && /^[0-9a-fA-F]+$/.test(s);

/**
 * A box for Safe's signed TX as text: filled from the clipboard when it holds hex,
 * editable, and checked only when the user taps Check.
 */
export function PasteSignedModal({visible, color, onSubmit, onClose, kind = 'signed'}: PasteSignedModalProps) {
  const t = useT();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const payout = kind === 'payout';
  const fits = (s: string) => (payout ? s.trim().startsWith('{') : isHex(clean(s)));

  const fromClipboard = async (explicit: boolean) => {
    const clip = (await Clipboard.getString()) ?? '';
    if (fits(clip)) {
      setText(clip.trim());
      setError(null);
    } else if (explicit) {
      setError(
        clip.trim()
          ? t(payout ? 'send.payoutClipboardNot' : 'send.safeClipboardNotTx')
          : t(payout ? 'send.payoutClipboardEmpty' : 'send.safeClipboardEmpty'),
      );
    }
  };

  useEffect(() => {
    if (!visible) return;
    setText('');
    setError(null);
    fromClipboard(false);
    // Back from Safe with this box open: take what was just copied there.
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') fromClipboard(false);
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const submit = () => {
    if (payout) {
      if (!fits(text)) {
        setError(t(text.trim() ? 'send.payoutClipboardNot' : 'send.safePasteEmpty'));
        return;
      }
      onSubmit(text.trim());
      return;
    }
    const hex = clean(text);
    if (!isHex(hex)) {
      setError(hex ? t('send.safeNotHex') : t('send.safePasteEmpty'));
      return;
    }
    onSubmit(hex);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.content}>
          <Text style={styles.title}>
            {t(payout ? 'send.payoutImport' : kind === 'broadcast' ? 'send.broadcastImport' : 'send.safePasteSigned')}
          </Text>
          <Text style={styles.hint}>
            {t(payout ? 'send.payoutHint' : kind === 'broadcast' ? 'send.broadcastHint' : 'send.safePasteHint')}
          </Text>
          <TextInput
            style={styles.input}
            value={text}
            onChangeText={v => {
              setText(v);
              setError(null);
            }}
            placeholder={payout ? '{"ver":"2","chain":…}' : '0200000001…'}
            placeholderTextColor={colors.textSecondary}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
          />
          {error && <Text style={styles.error}>{error}</Text>}
          <TouchableOpacity style={[styles.outline, {borderColor: color}]} onPress={() => fromClipboard(true)}>
            <Text style={[styles.outlineText, {color}]}>{t('send.safeFromClipboard')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.button, {backgroundColor: color}]} onPress={submit}>
            <Text style={styles.buttonText}>{t('send.safeCheckSigned')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.cancel} onPress={onClose}>
            <Text style={styles.cancelText}>{t('common.cancel')}</Text>
          </TouchableOpacity>
        </View>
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
  },
  title: {
    fontSize: fontSize.xl,
    fontWeight: 'bold',
    color: colors.text,
    marginBottom: spacing.sm,
    textAlign: 'center',
  },
  hint: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    marginBottom: spacing.md,
  },
  input: {
    minHeight: 120,
    maxHeight: 220,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: spacing.md,
    fontFamily: 'monospace',
    fontSize: fontSize.sm,
    color: colors.text,
    textAlignVertical: 'top',
    marginBottom: spacing.sm,
  },
  error: {
    color: colors.error,
    fontSize: fontSize.sm,
    marginBottom: spacing.sm,
  },
  outline: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  outlineText: {
    fontSize: fontSize.md,
    fontWeight: '600',
  },
  button: {
    borderRadius: 12,
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  buttonText: {
    color: colors.white,
    fontSize: fontSize.lg,
    fontWeight: '600',
  },
  cancel: {
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  cancelText: {
    color: colors.textSecondary,
    fontSize: fontSize.md,
  },
});
