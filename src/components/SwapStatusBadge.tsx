import React from 'react';
import {StyleSheet, Text} from 'react-native';
import type {SwapStatus} from '../store/swap-store';
import {colors, fontSize} from '../utils/theme';
import {useT} from '../i18n';

const COLORS: Record<SwapStatus, string> = {
  broadcast: colors.primary,
  processing: colors.primary,
  stale: colors.warning,
  completed: colors.success,
  closed: colors.textSecondary,
};

export function SwapStatusBadge({status}: {status: SwapStatus}) {
  const t = useT();
  const color = COLORS[status];
  return (
    <Text style={[styles.badge, {color, backgroundColor: color + '1f'}]}>
      {t(`swapOrder.status.${status}`)}
    </Text>
  );
}

const styles = StyleSheet.create({
  badge: {
    fontSize: fontSize.xs,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: 'hidden',
  },
});
