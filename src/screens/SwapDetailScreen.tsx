import {btcAddressPair} from '../crypto/address';
import {BtcAddressSwitch, BtcAddressKind} from '../components/BtcAddressSwitch';
import React, {useEffect, useState} from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  ActivityIndicator,
  Modal,
} from 'react-native';
import {SwapService} from './SwapListScreen';
import {CoinType} from '../coins/types';
import {getProvider} from '../api/api-registry';
import {sendTransaction} from '../coins/send-service';
import {verifyPassword} from '../account/account';
import {useAccountStore} from '../store/account-store';
import {useWalletStore} from '../store/wallet-store';
import {snapshotIncoming, useSwapStore} from '../store/swap-store';
import {SWAP_ACT_SUFFIX, specialSwapAct} from '../utils/swap-act';
import {
  IMPACT_HIGH,
  IMPACT_WARN,
  estimateSwap,
} from '../utils/swap-math';
import {colors, spacing, fontSize} from '../utils/theme';
import {useT} from '../i18n';
import {useSecureWhile} from '../utils/screen-security';

// Map ticker string to CoinType
function tickerToCoinType(tick: string): CoinType | null {
  const map: Record<string, CoinType> = {
    btc: CoinType.BTC, bch: CoinType.BCH, fch: CoinType.FCH,
    doge: CoinType.DOGE, eth: CoinType.ETH, usdt: CoinType.USDT, usdc: CoinType.USDC,
  };
  return map[tick.toLowerCase()] || null;
}

export function SwapDetailScreen({route, navigation}: any) {
  const t = useT();
  const {service} = route.params as {service: SwapService};
  const p = service.params;

  const {activeKeyId, keys, currentAccount} = useAccountStore();
  const {addPendingTx, getDisplayBalance, pendingTxs, balances} = useWalletStore();
  const addSwapOrder = useSwapStore(s => s.addOrder);
  const activeKey = keys.find(k => k.id === activeKeyId);

  const goodsCoin = tickerToCoinType(p.gTick);
  const moneyCoin = tickerToCoinType(p.mTick);
  const gTick = p.gTick.toUpperCase();
  const mTick = p.mTick.toUpperCase();

  const [gPoolRaw, setGPoolRaw] = useState<number>(0); // goods pool in satoshis
  const [mPoolRaw, setMPoolRaw] = useState<number>(0); // money pool in satoshis
  const [gDecimals, setGDecimals] = useState(8);
  const [mDecimals, setMDecimals] = useState(8);
  const [loadingPool, setLoadingPool] = useState(true);
  const [priceImpact, setPriceImpact] = useState(0);

  // Swap direction: 'buyMoney' = send goods get money, 'buyGoods' = send money get goods
  const [direction, setDirection] = useState<'buyMoney' | 'buyGoods'>('buyMoney');
  const [inputAmount, setInputAmount] = useState('');
  const [outputAmount, setOutputAmount] = useState('');
  const [password, setPassword] = useState('');
  const [showConfirm, setShowConfirm] = useState(false);
  // The password prompt is an in-screen overlay, not a Modal, so it needs no
  // wait before showing.
  useSecureWhile(showConfirm);
  const [sending, setSending] = useState(false);
  // BTC in a swap uses one of the key's two addresses, classic 1… by default: the
  // swap pays from it (and only from it) and the payout is watched for on it.
  const [btcKind, setBtcKind] = useState<BtcAddressKind>('legacy');

  const swapFeeRate = parseFloat(p.swapFee || '0') + parseFloat(p.serviceFee || '0');

  // Fetch pool balances
  useEffect(() => {
    fetchPoolBalances();
  }, []);

  /** Reads both pool reserves and returns them. */
  const fetchPoolBalances = async (): Promise<{g: number; m: number} | null> => {
    setLoadingPool(true);
    try {
      const {COINS} = require('../coins/registry');
      let g = gPoolRaw;
      let m = mPoolRaw;
      if (goodsCoin) {
        setGDecimals(COINS[goodsCoin].decimals);
        g = Number(await getProvider(goodsCoin).getBalance(p.gAddr));
        setGPoolRaw(g);
      }
      if (moneyCoin) {
        setMDecimals(COINS[moneyCoin].decimals);
        m = Number(await getProvider(moneyCoin).getBalance(p.mAddr));
        setMPoolRaw(m);
      }
      return {g, m};
    } catch (err: any) {
      console.warn('[SwapDetail] Failed to fetch pool:', err.message);
      return null;
    } finally {
      setLoadingPool(false);
    }
  };

  const toHuman = (raw: number, decimals: number) => {
    if (raw === 0) return '0';
    const str = raw.toString().padStart(decimals + 1, '0');
    const int = str.slice(0, -decimals) || '0';
    const frac = str.slice(-decimals).replace(/0+$/, '');
    return frac ? `${int}.${frac}` : int;
  };

  const toRaw = (human: string, decimals: number): number => {
    const parts = human.split('.');
    const int = parts[0] || '0';
    let frac = parts[1] || '';
    frac = frac.padEnd(decimals, '0').slice(0, decimals);
    return parseInt(int + frac, 10) || 0;
  };

  // AMM calculation: x*y=k, against the given (or last read) reserves.
  const estimateFor = (input: string, g = gPoolRaw, m = mPoolRaw) => {
    if (!input || !(parseFloat(input) > 0)) return null;
    const inDecimals = direction === 'buyMoney' ? gDecimals : mDecimals;
    const deltaIn = toRaw(input, inDecimals);
    return direction === 'buyMoney'
      ? estimateSwap(g, m, deltaIn, swapFeeRate)
      : estimateSwap(m, g, deltaIn, swapFeeRate);
  };

  const calculate = (input: string) => {
    setInputAmount(input);
    const est = estimateFor(input);
    const outDecimals = direction === 'buyMoney' ? mDecimals : gDecimals;
    setOutputAmount(est ? toHuman(est.outRaw, outDecimals) : '');
    setPriceImpact(est ? est.priceImpact : 0);
  };

  const sendTick = direction === 'buyMoney' ? gTick : mTick;
  const receiveTick = direction === 'buyMoney' ? mTick : gTick;
  const sendCoin = direction === 'buyMoney' ? goodsCoin : moneyCoin;
  const receiveCoin = direction === 'buyMoney' ? moneyCoin : goodsCoin;
  const sendAddr = direction === 'buyMoney' ? p.gAddr : p.mAddr;
  const sendDecimals = direction === 'buyMoney' ? gDecimals : mDecimals;
  const receiveDecimals = direction === 'buyMoney' ? mDecimals : gDecimals;

  // My balances
  const myGoodsRaw = goodsCoin ? getDisplayBalance(goodsCoin) : '0';
  const myMoneyRaw = moneyCoin ? getDisplayBalance(moneyCoin) : '0';
  const btcPair = activeKey ? btcAddressPair(activeKey.addresses[CoinType.BTC] || '') : null;
  const swapAddress = (c: CoinType | null | undefined) =>
    !c || !activeKey ? '' : c === CoinType.BTC && btcPair ? btcPair[btcKind] : activeKey.addresses[c];
  const btcPartRaw = balances[CoinType.BTC]?.parts?.find(x => x.address === swapAddress(CoinType.BTC))?.balanceRaw;
  const mySendRaw =
    sendCoin === CoinType.BTC && btcPartRaw !== undefined
      ? btcPartRaw
      : direction === 'buyMoney' ? myGoodsRaw : myMoneyRaw;
  const myReceiveRaw = direction === 'buyMoney' ? myMoneyRaw : myGoodsRaw;

  const price = gPoolRaw > 0 && mPoolRaw > 0
    ? direction === 'buyMoney'
      ? (mPoolRaw / Math.pow(10, mDecimals)) / (gPoolRaw / Math.pow(10, gDecimals))
      : (gPoolRaw / Math.pow(10, gDecimals)) / (mPoolRaw / Math.pow(10, mDecimals))
    : 0;

  const impactColor =
    priceImpact >= IMPACT_HIGH
      ? colors.error
      : priceImpact >= IMPACT_WARN
        ? colors.warning
        : colors.text;
  const showRisk =
    !!outputAmount && priceImpact >= IMPACT_WARN;

  const handleSwap = async () => {
    if (!inputAmount || parseFloat(inputAmount) <= 0) {
      Alert.alert(t('common.error'), t('swapDetail.enterAmount'));
      return;
    }
    if (!sendCoin) {
      Alert.alert(t('common.error'), t('swapDetail.coinNotSupported', {tick: sendTick}));
      return;
    }
    const act = specialSwapAct(inputAmount);
    if (act) {
      Alert.alert(
        t('swapDetail.specialActTitle'),
        t('swapDetail.specialActMsg', {
          suffix: SWAP_ACT_SUFFIX[act],
          act: t(`swapDetail.specialAct.${act}`),
        }),
      );
      return;
    }
    if (activeKey?.isWatchOnly) {
      Alert.alert(t('common.error'), t('swapDetail.watchOnlyError'));
      return;
    }

    // Re-read the pool: the screen may have been open a while.
    const before = estimateFor(inputAmount);
    const fresh = await fetchPoolBalances();
    const est = fresh ? estimateFor(inputAmount, fresh.g, fresh.m) : before;
    if (!est || est.outRaw <= 0) {
      Alert.alert(t('common.error'), t('swapDetail.noOutput'));
      return;
    }
    const outHuman = toHuman(est.outRaw, receiveDecimals);
    setOutputAmount(outHuman);
    setPriceImpact(est.priceImpact);

    const reasons: string[] = [];
    if (before && est.outRaw < before.outRaw * 0.99) {
      reasons.push(
        t('swapDetail.riskPoolMoved', {
          was: toHuman(before.outRaw, receiveDecimals),
          now: outHuman,
          tick: receiveTick,
        }),
      );
    }
    if (est.priceImpact >= IMPACT_HIGH) {
      reasons.push(
        t('swapDetail.riskImpact', {pct: (est.priceImpact * 100).toFixed(1)}),
      );
    }
    const proceed = () => {
      setPassword('');
      setShowConfirm(true);
    };
    if (reasons.length === 0) {
      proceed();
      return;
    }
    Alert.alert(
      t('swapDetail.riskTitle'),
      reasons.join('\n\n') + '\n\n' + t('swapDetail.riskTail'),
      [
        {text: t('common.cancel'), style: 'cancel'},
        {text: t('swapDetail.swapAnyway'), style: 'destructive', onPress: proceed},
      ],
    );
  };

  const handleConfirmSwap = async () => {
    if (!password.trim()) {
      Alert.alert(t('common.error'), t('swapDetail.enterPassword'));
      return;
    }
    if (!currentAccount || !verifyPassword(password, currentAccount.id)) {
      Alert.alert(t('common.error'), t('swapDetail.incorrectPassword'));
      return;
    }
    if (!sendCoin || !activeKey?.privateKey) return;

    setShowConfirm(false);
    setSending(true);
    try {
      const receiveAddress = swapAddress(receiveCoin);
      const fromAddress = swapAddress(sendCoin);
      // Snapshot incoming txs before broadcasting so a later new one can be
      // recognised as the payout.
      const baselineTxids =
        receiveCoin && receiveAddress
          ? await snapshotIncoming(receiveCoin, receiveAddress)
          : null;
      const result = await sendTransaction({
        coin: sendCoin,
        fromAddress,
        toAddress: sendAddr,
        amount: inputAmount,
        privateKey: activeKey.privateKey,
        spendOnlyFrom: sendCoin === CoinType.BTC,
      });

      const rawAmount = toRaw(inputAmount, sendDecimals);
      addPendingTx({
        txid: result.txid,
        coin: sendCoin,
        fromAddress,
        toAddress: sendAddr,
        amount: String(rawAmount),
        fee: '0',
        timestamp: Date.now(),
        balanceAtSend: balances[sendCoin]?.balanceRaw,
      });

      if (receiveCoin && receiveAddress) {
        addSwapOrder({
          id: result.txid,
          keyId: activeKey.id,
          createdAt: Date.now(),
          serviceId: service.id,
          serviceName: service.stdName,
          dealer: service.dealer,
          gTick,
          mTick,
          sendCoin,
          sendAddress: fromAddress,
          sendAmountRaw: String(rawAmount),
          poolAddress: sendAddr,
          confirmsNeeded:
            parseInt(direction === 'buyMoney' ? p.gConfirm : p.mConfirm, 10) || 1,
          depositSeen: false,
          depositConfirms: 0,
          receiveCoin,
          receiveAddress,
          expectedRaw: String(toRaw(outputAmount || '0', receiveDecimals)),
          receivePoolRaw: String(direction === 'buyMoney' ? mPoolRaw : gPoolRaw),
          priceImpact,
          baselineTxids,
        });
        navigation.replace('SwapOrder', {orderId: result.txid});
      } else {
        Alert.alert(
          t('swapDetail.swapSubmitted'),
          t('swapDetail.swapSubmittedMsg', {inputAmount, sendTick, outputAmount, receiveTick, txid: result.txid}),
          [{text: t('common.ok'), onPress: () => navigation.goBack()}],
        );
      }
    } catch (err: any) {
      Alert.alert(t('swapDetail.swapFailed'), err.message);
    } finally {
      setSending(false);
      setPassword('');
    }
  };

  return (
    <ScrollView style={styles.container}>
      <View style={styles.pairHeader}>
        <Text style={styles.pairTitle}>{gTick} ⇄ {mTick}</Text>
        <Text style={styles.pairSub}>{p.goods} / {p.money}</Text>
      </View>

      {/* Pool info */}
      <View style={styles.poolSection}>
        <Text style={styles.sectionTitle}>{t('swapDetail.poolReserves')}</Text>
        {loadingPool ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <View style={styles.poolRow}>
            <View style={styles.poolItem}>
              <Text style={styles.poolTick}>{gTick}</Text>
              <Text style={styles.poolValue}>{toHuman(gPoolRaw, gDecimals)}</Text>
            </View>
            <View style={styles.poolItem}>
              <Text style={styles.poolTick}>{mTick}</Text>
              <Text style={styles.poolValue}>{toHuman(mPoolRaw, mDecimals)}</Text>
            </View>
          </View>
        )}
        {price > 0 && (
          <Text style={styles.priceText}>
            {t('swapDetail.priceLine', {sendTick, price: price.toFixed(6), receiveTick})}
          </Text>
        )}
      </View>

      {/* Direction toggle */}
      <View style={styles.directionRow}>
        <TouchableOpacity
          style={[styles.dirButton, direction === 'buyMoney' && styles.dirButtonActive]}
          onPress={() => { setDirection('buyMoney'); setInputAmount(''); setOutputAmount(''); setPriceImpact(0); }}>
          <Text style={[styles.dirText, direction === 'buyMoney' && styles.dirTextActive]}>
            {gTick} → {mTick}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.dirButton, direction === 'buyGoods' && styles.dirButtonActive]}
          onPress={() => { setDirection('buyGoods'); setInputAmount(''); setOutputAmount(''); setPriceImpact(0); }}>
          <Text style={[styles.dirText, direction === 'buyGoods' && styles.dirTextActive]}>
            {mTick} → {gTick}
          </Text>
        </TouchableOpacity>
      </View>

      {/* My balances */}
      <View style={styles.myBalanceRow}>
        <View style={styles.myBalanceItem}>
          <Text style={styles.myBalanceLabel}>{t('swapDetail.myCoin', {tick: gTick})}</Text>
          <Text style={styles.myBalanceValue}>{toHuman(Number(myGoodsRaw), gDecimals)}</Text>
        </View>
        <View style={styles.myBalanceItem}>
          <Text style={styles.myBalanceLabel}>{t('swapDetail.myCoin', {tick: mTick})}</Text>
          <Text style={styles.myBalanceValue}>{toHuman(Number(myMoneyRaw), mDecimals)}</Text>
        </View>
      </View>

      {/* Swap form */}
      <View style={styles.formSection}>
        <View style={styles.sendLabelRow}>
          <Text style={styles.fieldLabel}>{t('swapDetail.youSend', {tick: sendTick})}</Text>
          <TouchableOpacity onPress={() => calculate(toHuman(Number(mySendRaw), sendDecimals))}>
            <Text style={styles.maxButton}>{t('swapDetail.max')}</Text>
          </TouchableOpacity>
        </View>
        <TextInput
          style={styles.input}
          value={inputAmount}
          onChangeText={calculate}
          placeholder={t('swapDetail.amountPlaceholder')}
          placeholderTextColor={colors.textLight}
          keyboardType="decimal-pad"
        />

        <Text style={styles.fieldLabel}>{t('swapDetail.youReceive', {tick: receiveTick})}</Text>
        <View style={styles.outputBox}>
          <Text style={styles.outputText}>
            {outputAmount || '0'}
          </Text>
        </View>

        {!!outputAmount && (
          <View style={styles.feeRow}>
            <Text style={styles.feeLabel}>{t('swapDetail.priceImpact')}</Text>
            <Text style={[styles.feeValue, {color: impactColor}]}>
              {priceImpact < 0.0001 ? '<0.01' : (priceImpact * 100).toFixed(2)}%
            </Text>
          </View>
        )}
        <View style={styles.feeRow}>
          <Text style={styles.feeLabel}>{t('swapDetail.totalFee')}</Text>
          <Text style={styles.feeValue}>{(swapFeeRate * 100).toFixed(1)}%</Text>
        </View>
        <View style={styles.feeRow}>
          <Text style={styles.feeLabel}>{t('swapDetail.confirmationsNeeded')}</Text>
          <Text style={styles.feeValue}>
            {direction === 'buyMoney' ? p.gConfirm : p.mConfirm}
          </Text>
        </View>
      </View>

      {showRisk && (
        <View
          style={[
            styles.riskBox,
            priceImpact >= IMPACT_HIGH && {
              borderColor: colors.error + '66',
              backgroundColor: colors.error + '12',
            },
          ]}>
          <Text style={styles.riskText}>
            {t('swapDetail.riskNote', {
              confirms: direction === 'buyMoney' ? p.gConfirm : p.mConfirm,
            })}
          </Text>
        </View>
      )}

      {(sendCoin === CoinType.BTC || receiveCoin === CoinType.BTC) && btcPair && (
        <View>
          <Text style={styles.feeLabel}>{t('swapDetail.btcAddress')}</Text>
          <BtcAddressSwitch value={btcKind} onChange={setBtcKind} color={colors.primary} />
          <Text style={styles.btcAddressText} selectable>{btcPair[btcKind]}</Text>
        </View>
      )}

      <TouchableOpacity
        style={[styles.swapButton, sending && styles.swapButtonDisabled]}
        onPress={handleSwap}
        disabled={sending || loadingPool}>
        {sending ? (
          <ActivityIndicator color={colors.white} />
        ) : (
          <Text style={styles.swapButtonText}>
            {t('swapDetail.swapAction', {sendTick, receiveTick})}
          </Text>
        )}
      </TouchableOpacity>

      {/* Waiting dialog: from the password confirm until the order page opens.
          Back is ignored so the deposit is never left half-recorded. */}
      <Modal visible={sending} transparent animationType="fade" onRequestClose={() => {}}>
        <View style={styles.waitOverlay}>
          <View style={styles.waitBox}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={styles.waitTitle}>{t('swapDetail.submitting')}</Text>
            <Text style={styles.waitText}>
              {t('swapDetail.submittingMsg', {inputAmount, sendTick})}
            </Text>
          </View>
        </View>
      </Modal>

      {/* Password confirmation modal */}
      {showConfirm && (
        <View style={styles.confirmOverlay}>
          <View style={styles.confirmBox}>
            <Text style={styles.confirmTitle}>{t('swapDetail.confirmSwap')}</Text>
            <Text style={styles.confirmDesc}>
              {t('swapDetail.confirmDesc', {inputAmount, sendTick, outputAmount, receiveTick})}
            </Text>
            <TextInput
              style={styles.confirmInput}
              value={password}
              onChangeText={setPassword}
              placeholder={t('swapDetail.enterPasswordPlaceholder')}
              placeholderTextColor={colors.textLight}
              secureTextEntry
              autoFocus
            />
            <TouchableOpacity style={styles.confirmButton} onPress={handleConfirmSwap}>
              <Text style={styles.confirmButtonText}>{t('common.confirm')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.cancelButton}
              onPress={() => { setShowConfirm(false); setPassword(''); }}>
              <Text style={styles.cancelText}>{t('common.cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  btcAddressText: {
    fontSize: 12,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: 12,
  },
  container: {flex: 1, backgroundColor: colors.background},
  pairHeader: {
    alignItems: 'center', padding: spacing.lg, paddingBottom: spacing.md,
    backgroundColor: colors.primary + '10',
  },
  pairTitle: {fontSize: fontSize.xxl, fontWeight: 'bold', color: colors.text},
  pairSub: {fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'capitalize'},
  poolSection: {padding: spacing.lg},
  sectionTitle: {
    fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase',
    letterSpacing: 1, marginBottom: spacing.sm,
  },
  poolRow: {flexDirection: 'row', gap: spacing.md},
  poolItem: {
    flex: 1, backgroundColor: colors.surface, borderRadius: 8, padding: spacing.md,
    borderWidth: 1, borderColor: colors.border, alignItems: 'center',
  },
  poolTick: {fontSize: fontSize.sm, color: colors.textSecondary, marginBottom: spacing.xs},
  poolValue: {fontSize: fontSize.lg, fontWeight: '600', color: colors.text},
  priceText: {
    fontSize: fontSize.sm, color: colors.primary, textAlign: 'center',
    marginTop: spacing.sm,
  },
  directionRow: {
    flexDirection: 'row', marginHorizontal: spacing.lg, gap: spacing.sm,
    marginBottom: spacing.md,
  },
  dirButton: {
    flex: 1, padding: spacing.sm, borderRadius: 8, alignItems: 'center',
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border,
  },
  dirButtonActive: {backgroundColor: colors.primary, borderColor: colors.primary},
  dirText: {fontSize: fontSize.md, fontWeight: '600', color: colors.text},
  dirTextActive: {color: colors.white},
  myBalanceRow: {
    flexDirection: 'row', marginHorizontal: spacing.lg, gap: spacing.sm,
    marginBottom: spacing.md,
  },
  myBalanceItem: {
    flex: 1, backgroundColor: colors.primary + '08', borderRadius: 8,
    padding: spacing.sm, alignItems: 'center',
    borderWidth: 1, borderColor: colors.primary + '20',
  },
  myBalanceLabel: {fontSize: fontSize.xs, color: colors.primary, marginBottom: 2},
  myBalanceValue: {fontSize: fontSize.md, fontWeight: '600', color: colors.text},
  sendLabelRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    marginBottom: spacing.xs,
  },
  maxButton: {
    fontSize: fontSize.xs, fontWeight: '600', color: colors.primary,
    backgroundColor: colors.primary + '15', paddingHorizontal: spacing.sm,
    paddingVertical: 2, borderRadius: 4, overflow: 'hidden',
  },
  formSection: {paddingHorizontal: spacing.lg},
  fieldLabel: {
    fontSize: fontSize.sm, color: colors.textSecondary, marginBottom: spacing.xs,
  },
  input: {
    backgroundColor: colors.surface, borderRadius: 12, padding: spacing.md,
    fontSize: fontSize.xl, color: colors.text, borderWidth: 1,
    borderColor: colors.border, marginBottom: spacing.md, textAlign: 'center',
  },
  outputBox: {
    backgroundColor: colors.surface, borderRadius: 12, padding: spacing.md,
    borderWidth: 1, borderColor: colors.border, marginBottom: spacing.md,
    alignItems: 'center',
  },
  outputText: {fontSize: fontSize.xl, fontWeight: '600', color: colors.success},
  feeRow: {
    flexDirection: 'row', justifyContent: 'space-between',
    paddingVertical: spacing.xs,
  },
  feeLabel: {fontSize: fontSize.sm, color: colors.textSecondary},
  feeValue: {fontSize: fontSize.sm, color: colors.text, fontWeight: '600'},
  riskBox: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.warning + '59',
    backgroundColor: colors.warning + '1a',
  },
  riskText: {fontSize: fontSize.sm, color: colors.text, lineHeight: 20},
  swapButton: {
    backgroundColor: colors.primary, borderRadius: 12, padding: spacing.md,
    alignItems: 'center', margin: spacing.lg,
  },
  swapButtonDisabled: {opacity: 0.6},
  swapButtonText: {color: colors.white, fontSize: fontSize.lg, fontWeight: '600'},
  confirmOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center',
    alignItems: 'center', padding: spacing.lg,
  },
  confirmBox: {
    backgroundColor: colors.surface, borderRadius: 16, padding: spacing.xl,
    width: '100%', maxWidth: 360,
  },
  waitOverlay: {
    flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center',
    alignItems: 'center', padding: spacing.lg,
  },
  waitBox: {
    backgroundColor: colors.surface, borderRadius: 16, padding: spacing.xl,
    width: '100%', maxWidth: 320, alignItems: 'center',
  },
  waitTitle: {
    fontSize: fontSize.lg, fontWeight: '600', color: colors.text,
    marginTop: spacing.md,
  },
  waitText: {
    fontSize: fontSize.sm, color: colors.textSecondary, textAlign: 'center',
    marginTop: spacing.xs, lineHeight: 20,
  },
  confirmTitle: {fontSize: fontSize.xl, fontWeight: 'bold', color: colors.text, marginBottom: spacing.md},
  confirmDesc: {fontSize: fontSize.md, color: colors.textSecondary, marginBottom: spacing.lg},
  confirmInput: {
    backgroundColor: colors.background, borderRadius: 12, padding: spacing.md,
    fontSize: fontSize.lg, color: colors.text, borderWidth: 1,
    borderColor: colors.border, marginBottom: spacing.md,
  },
  confirmButton: {
    backgroundColor: colors.primary, borderRadius: 12, padding: spacing.md,
    alignItems: 'center', marginBottom: spacing.sm,
  },
  confirmButtonText: {color: colors.white, fontSize: fontSize.lg, fontWeight: '600'},
  cancelButton: {padding: spacing.md, alignItems: 'center'},
  cancelText: {color: colors.textSecondary, fontSize: fontSize.md},
});
