import React, {useState} from 'react';
import {ScrollView, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {formatAddress, formatCoinBalance} from '../utils/format';
import {
  SWAP_STALE_MS,
  SwapOrder,
  swapStatus,
  useSwapStore,
} from '../store/swap-store';
import {SwapStatusBadge} from '../components/SwapStatusBadge';
import {colors, spacing, fontSize} from '../utils/theme';
import {TFunc, useT} from '../i18n';

function Row({label, value}: {label: string; value: string}) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

function CopyRow({label, value}: {label: string; value: string}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <TouchableOpacity
      style={styles.row}
      onPress={() => {
        Clipboard.setString(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, styles.mono]}>
        {copied ? t('swapOrder.copied') : formatAddress(value, 8, 6)}
      </Text>
    </TouchableOpacity>
  );
}

function depositText(o: SwapOrder, t: TFunc): string {
  if (!o.depositSeen) return t('swapOrder.depositPending');
  if (o.depositConfirms > 0) {
    return t('swapOrder.depositConfirms', {
      n: o.depositConfirms,
      needed: o.confirmsNeeded,
    });
  }
  return t('swapOrder.depositOnChain');
}

function Step({
  index,
  title,
  state,
  children,
}: {
  index: number;
  title: string;
  state: 'idle' | 'active' | 'done';
  children: React.ReactNode;
}) {
  const dotBg =
    state === 'done'
      ? colors.success
      : state === 'active'
        ? colors.primary
        : colors.background;
  return (
    <View
      style={[
        styles.step,
        state === 'active' && {borderColor: colors.primary},
        state === 'idle' && {opacity: 0.6},
      ]}>
      <View style={styles.stepHead}>
        <View style={[styles.dot, {backgroundColor: dotBg}]}>
          <Text
            style={[
              styles.dotText,
              state !== 'idle' && {color: colors.white},
            ]}>
            {state === 'done' ? '✓' : index}
          </Text>
        </View>
        <Text style={styles.stepTitle}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

export function SwapOrderScreen({route, navigation}: any) {
  const t = useT();
  const orderId = route.params?.orderId as string;
  const order = useSwapStore(s => s.orders.find(o => o.id === orderId));
  const checking = useSwapStore(s => s.checking);
  const checkOrders = useSwapStore(s => s.checkOrders);
  const dismissOrder = useSwapStore(s => s.dismissOrder);
  const removeOrder = useSwapStore(s => s.removeOrder);
  const rejectPayout = useSwapStore(s => s.rejectPayout);

  if (!order) {
    return <View style={styles.container} />;
  }

  const status = swapStatus(order);
  const depositDone = order.depositSeen;
  const payoutDone = status === 'completed';
  const finished = status === 'completed' || status === 'closed';
  // Received vs estimated, in percent (negative = less than estimated).
  const expectedNum = Number(order.expectedRaw);
  const diffPct =
    payoutDone && expectedNum > 0
      ? ((Number(order.payoutRaw || 0) - expectedNum) / expectedNum) * 100
      : 0;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <Text style={styles.heroTitle}>
          {order.sendCoin} → {order.receiveCoin}
        </Text>
        <Text style={styles.heroSub}>
          {order.serviceName || formatAddress(order.serviceId, 6, 4)} ·{' '}
          {new Date(order.createdAt).toLocaleString()}
        </Text>
        <View style={{marginTop: spacing.sm}}>
          <SwapStatusBadge status={status} />
        </View>
      </View>

      <Step
        index={1}
        title={t('swapOrder.depositStep')}
        state={depositDone ? 'done' : 'active'}>
        <Row
          label={t('swapOrder.sent')}
          value={`${formatCoinBalance(order.sendAmountRaw, order.sendCoin)} ${order.sendCoin}`}
        />
        <Row label={t('swapOrder.statusLabel')} value={depositText(order, t)} />
        <CopyRow label={t('swapOrder.txid')} value={order.id} />
        <CopyRow label={t('swapOrder.poolAddress')} value={order.poolAddress} />
      </Step>

      <Step
        index={2}
        title={t('swapOrder.payoutStep')}
        state={payoutDone ? 'done' : depositDone ? 'active' : 'idle'}>
        {payoutDone ? (
          <>
            <Row
              label={t('swapOrder.received')}
              value={`${formatCoinBalance(order.payoutRaw || '0', order.receiveCoin)} ${order.receiveCoin}`}
            />
            <Row
              label={t('swapOrder.expected')}
              value={`~${formatCoinBalance(order.expectedRaw, order.receiveCoin)} ${order.receiveCoin}`}
            />
            <CopyRow label={t('swapOrder.txid')} value={order.payoutTxid!} />
          </>
        ) : (
          <>
            <Row
              label={t('swapOrder.expected')}
              value={`~${formatCoinBalance(order.expectedRaw, order.receiveCoin)} ${order.receiveCoin}`}
            />
            <Row
              label={t('swapOrder.statusLabel')}
              value={
                depositDone
                  ? t('swapOrder.payoutWaiting')
                  : t('swapOrder.payoutWaitsDeposit')
              }
            />
          </>
        )}
        <CopyRow label={t('swapOrder.yourAddress')} value={order.receiveAddress} />
      </Step>

      {status === 'stale' && (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>
            {t('swapOrder.staleNotice', {
              hours: Math.round(SWAP_STALE_MS / 3600000),
            })}
          </Text>
          <CopyRow label={t('swapOrder.service')} value={order.serviceId} />
          <CopyRow label={t('swapOrder.dealer')} value={order.dealer} />
        </View>
      )}

      {payoutDone && Math.abs(diffPct) >= 5 && (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>
            {t(diffPct < 0 ? 'swapOrder.diffLess' : 'swapOrder.diffMore', {
              pct: Math.abs(diffPct).toFixed(1),
            })}
          </Text>
        </View>
      )}

      {payoutDone && order.payoutLoose && (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>
            {t('swapOrder.looseNotice', {tick: order.receiveCoin})}
          </Text>
          <TouchableOpacity
            style={[styles.ghostBtn, styles.rejectBtn]}
            onPress={() => rejectPayout(order.id)}>
            <Text style={styles.ghostBtnText}>{t('swapOrder.notThisPayout')}</Text>
          </TouchableOpacity>
        </View>
      )}

      {payoutDone && !order.payoutLoose && (
        <Text style={styles.hint}>
          {t('swapOrder.matchHint', {tick: order.receiveCoin})}
        </Text>
      )}

      {!finished ? (
        <View style={styles.buttonRow}>
          <TouchableOpacity
            style={[styles.primaryBtn, checking && {opacity: 0.6}]}
            disabled={checking}
            onPress={() => checkOrders(order.keyId)}>
            <Text style={styles.primaryBtnText}>
              {checking ? t('swapOrder.checking') : t('swapOrder.checkNow')}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.ghostBtn}
            onPress={() => dismissOrder(order.id)}>
            <Text style={styles.ghostBtnText}>{t('swapOrder.stopTracking')}</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity
          style={[styles.ghostBtn, {marginTop: spacing.lg}]}
          onPress={() => {
            removeOrder(order.id);
            navigation.goBack();
          }}>
          <Text style={styles.ghostBtnText}>{t('swapOrder.remove')}</Text>
        </TouchableOpacity>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: colors.background},
  content: {padding: spacing.md, paddingBottom: spacing.xxl},
  hero: {
    alignItems: 'center',
    padding: spacing.lg,
    borderRadius: 12,
    backgroundColor: colors.primary + '14',
    marginBottom: spacing.md,
  },
  heroTitle: {fontSize: fontSize.xxl, fontWeight: 'bold', color: colors.text},
  heroSub: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    marginTop: spacing.xs,
    textAlign: 'center',
  },
  step: {
    backgroundColor: colors.surface,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  stepHead: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  dot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm,
  },
  dotText: {fontSize: fontSize.xs, fontWeight: '600', color: colors.textSecondary},
  stepTitle: {fontSize: fontSize.md, fontWeight: '600', color: colors.text},
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 3,
  },
  rowLabel: {fontSize: fontSize.sm, color: colors.textSecondary, marginRight: spacing.md},
  rowValue: {fontSize: fontSize.sm, color: colors.text, flexShrink: 1, textAlign: 'right'},
  mono: {fontFamily: 'monospace'},
  notice: {
    backgroundColor: colors.warning + '1a',
    borderWidth: 1,
    borderColor: colors.warning + '59',
    borderRadius: 10,
    padding: spacing.md,
    marginTop: spacing.sm,
  },
  noticeText: {
    fontSize: fontSize.sm,
    color: colors.text,
    lineHeight: 20,
    marginBottom: spacing.xs,
  },
  hint: {fontSize: fontSize.xs, color: colors.textLight, marginTop: spacing.sm},
  buttonRow: {flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg},
  primaryBtn: {
    flex: 1,
    backgroundColor: colors.primary,
    borderRadius: 12,
    padding: spacing.md,
    alignItems: 'center',
  },
  primaryBtnText: {color: colors.white, fontSize: fontSize.md, fontWeight: '600'},
  ghostBtn: {
    flex: 1,
    borderRadius: 12,
    padding: spacing.md,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  rejectBtn: {flex: 0, marginTop: spacing.sm},
  ghostBtnText: {color: colors.textSecondary, fontSize: fontSize.md},
});
