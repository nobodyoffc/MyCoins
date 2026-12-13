import React from 'react';
import {View, Text, TouchableOpacity, StyleSheet} from 'react-native';
import {colors, spacing, fontSize} from '../utils/theme';
import {useT} from '../i18n';

export type BtcAddressKind = 'segwit' | 'legacy';

/** Chooses between the key's native SegWit (bc1q…) and classic (1…) BTC address. */
export function BtcAddressSwitch({
  value,
  onChange,
  color,
}: {
  value: BtcAddressKind;
  onChange: (k: BtcAddressKind) => void;
  color: string;
}) {
  const t = useT();
  const option = (k: BtcAddressKind, label: string) => (
    <TouchableOpacity
      key={k}
      style={[styles.option, value === k && {backgroundColor: color, borderColor: color}]}
      onPress={() => onChange(k)}>
      <Text style={[styles.text, value === k && styles.selectedText]}>{label}</Text>
    </TouchableOpacity>
  );
  return (
    <View style={styles.row}>
      {option('segwit', t('components.btcSegwit'))}
      {option('legacy', t('components.btcLegacy'))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.md,
    alignSelf: 'center',
  },
  option: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
  },
  text: {
    fontSize: fontSize.sm,
    color: colors.text,
  },
  selectedText: {
    color: colors.white,
    fontWeight: '600',
  },
});
