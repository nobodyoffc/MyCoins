import React, {useEffect, useMemo, useState} from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ScrollView,
  ActivityIndicator,
  Modal,
} from 'react-native';
import {CoinType} from '../coins/types';
import {COINS} from '../coins/registry';
import {
  sendTransaction,
  getMinFeeRate,
  DEFAULT_FEE_RATES,
  estimateUtxoFee,
  fetchUtxos,
  broadcastRaw,
  fetchRawTx,
  parseAmountSats,
  amountFromRaw,
  maxUtxoSend,
  maxAccountSend,
  MAX_SEND_INPUTS,
  parseAmountRaw,
  fetchEthTxParams,
} from '../coins/send-service';
import {buildSafeEthRequest, checkSignedEthTx, isWholeSignedEthTx, toChecksumAddress} from '../coins/eth/offline-eth';
import {
  attachPrevTxs,
  buildSafeRequest,
  canSignWithSafe,
  checkSignedTx,
  joinSignedParts,
  qrChunks,
  orderSignedParts,
} from '../coins/offline-sign';
import {SafeSignModal} from '../components/SafeSignModal';
import {DealerPayout, checkSignedPayout, parsePayout} from '../coins/dealer-payout';
import {ReviewedTx, reviewSignedTx} from '../coins/signed-import';
import {useAccountStore} from '../store/account-store';
import {useWalletStore} from '../store/wallet-store';
import {useSettingsStore} from '../store/settings-store';
import {verifyPassword} from '../account/account';
import {formatCoinBalance, coinColor} from '../utils/format';
import {colors, spacing, fontSize} from '../utils/theme';
import {useT} from '../i18n';
import {useSecureWhile} from '../utils/screen-security';
import {QrScanIcon} from '../components/TabIcons';
import {QrScannerModal} from '../components/QrScannerModal';
import {PasteSignedModal} from '../components/PasteSignedModal';
import {addressProblem} from '../coins/address-script';
import {btcAddressPair} from '../crypto/address';

const UTXO_ADDRESS_COINS = [CoinType.BTC, CoinType.BCH, CoinType.FCH, CoinType.DOGE];

/**
 * Pull a plain address out of a scanned QR code.
 *
 * Wallets commonly encode BIP-21 style payment URIs ("bitcoin:1Abc…?amount=0.1")
 * rather than a bare address, so strip the scheme and any query string. Anything
 * that isn't a URI is returned as-is.
 */
function addressFromScan(value: string): string {
  const trimmed = value.trim();
  const withoutScheme = trimmed.includes(':')
    ? trimmed.slice(trimmed.indexOf(':') + 1)
    : trimmed;
  return withoutScheme.split('?')[0].trim();
}

/** What MyCoins showed Safe, and the payment it asks for (raw amount, in the coin's smallest unit). */
interface SafeSend {
  json: string;
  payTo: string;
  payAmount: string;
  utxo?: ReturnType<typeof buildSafeRequest>;
  eth?: ReturnType<typeof buildSafeEthRequest>;
  /** A dealer payout from the MySwap engine, signed in Safe exactly as the engine wrote it. */
  dealer?: DealerPayout;
  /** A TX signed in Safe outside MyCoins, checked on its own and pasted only to broadcast. */
  imported?: ReviewedTx;
}

/** The payment being confirmed: the amount large and the whole address, never cut short. */
function PaymentHighlight({amount, to, color}: {amount: string; to: string; color: string}) {
  const t = useT();
  return (
    <View style={[styles.payBox, {borderColor: color, backgroundColor: color + '12'}]}>
      <Text style={styles.payLabel}>{t('send.payAmount')}</Text>
      <Text style={styles.payAmount}>{amount}</Text>
      <Text style={[styles.payLabel, styles.payLabelGap]}>{t('send.payTo')}</Text>
      <Text style={styles.payAddress} selectable>
        {to}
      </Text>
    </View>
  );
}

export function SendScreen({route, navigation}: any) {
  const t = useT();
  const {coin} = route.params as {coin: CoinType};
  const config = COINS[coin];
  const color = coinColor(coin);

  const {activeKeyId, keys, currentAccount} = useAccountStore();
  const {balances, addPendingTx} = useWalletStore();
  const {getFeeRate} = useSettingsStore();

  const activeKey = keys.find(k => k.id === activeKeyId);
  const balance = balances[coin];

  const isUtxo = config.model === 'utxo';
  const minFeeRate = getMinFeeRate(coin);
  const defaultFeeRate = isUtxo
    ? getFeeRate(coin) ?? DEFAULT_FEE_RATES[coin] ?? minFeeRate
    : 0;

  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const passwordModalShown = useSecureWhile(showPasswordModal);
  const [password, setPassword] = useState('');
  const [showAdvancedFee, setShowAdvancedFee] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [feeRateInput, setFeeRateInput] = useState(String(defaultFeeRate));
  // Watch-only send signed by Safe: the request shown as QR, and Safe's signed TX scanned back.
  // The request shown to Safe: a UTXO-chain request, or an ETH one (ETH, USDT, USDC).
  const [safeRequest, setSafeRequest] = useState<SafeSend | null>(null);
  const [signedParts, setSignedParts] = useState<string[]>([]);
  const [showSignedScanner, setShowSignedScanner] = useState(false);
  const [showPasteSigned, setShowPasteSigned] = useState(false);
  const [showPastePayout, setShowPastePayout] = useState(false);
  const [showPasteBroadcast, setShowPasteBroadcast] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  // A checked signed TX waiting for the user's go-ahead, and the last problem to show.
  // Both live in modals of their own: an Alert opened while one modal closes and
  // another opens ends up behind the new modal on Android.
  const [signedReady, setSignedReady] = useState<{hex: string; fee: string} | null>(null);
  const [signError, setSignError] = useState<string | null>(null);
  const isWatchOnly = !!activeKey?.isWatchOnly;

  // Rate that will actually be used: the typed value (or default), clamped to the
  // network floor. send-service applies the same clamp, so the preview can't lie.
  const parsedRate = Number(feeRateInput.trim());
  const chosenRate =
    Number.isInteger(parsedRate) && parsedRate > 0 ? parsedRate : defaultFeeRate;
  const effectiveFeeRate = Math.max(chosenRate, minFeeRate);
  // "Max": every coin of the sender (UTXO coins), kept so the send spends exactly
  // these; the amount follows the fee rate. Typing an amount ends it.
  const [maxPool, setMaxPool] = useState<any[] | null>(null);
  const maxPlan = useMemo(() => {
    if (!maxPool) return null;
    try {
      return maxUtxoSend(coin, maxPool, effectiveFeeRate, isWatchOnly);
    } catch {
      return null;
    }
  }, [maxPool, coin, effectiveFeeRate, isWatchOnly]);
  useEffect(() => {
    if (maxPool) setAmount(maxPlan ? amountFromRaw(maxPlan.amountSats, config.decimals) : '');
  }, [maxPool, maxPlan, config.decimals]);
  // Estimate for a typical 1-input / 2-output transaction; for Max, its own fee.
  const estFeeRaw = maxPlan ? String(maxPlan.fee) : String(estimateUtxoFee(effectiveFeeRate));

  // The sender's address: on BTC, Safe signs from the key's bc1q… address.
  const senderAddress = () =>
    coin === CoinType.BTC && isWatchOnly
      ? btcAddressPair(balance.address)?.segwit ?? balance.address
      : balance.address;

  const handleMax = async () => {
    setLoading(true);
    try {
      if (isUtxo) {
        const utxos = await fetchUtxos(coin, senderAddress(), '');
        // Throws when the coins can't pay the fee.
        maxUtxoSend(coin, utxos, effectiveFeeRate, isWatchOnly);
        setMaxPool(utxos);
      } else {
        setMaxPool(null);
        setAmount(amountFromRaw(await maxAccountSend(coin, balance.balanceRaw), config.decimals));
      }
    } catch (err: any) {
      Alert.alert(t('common.error'), err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSend = async () => {
    if (!recipient.trim()) {
      Alert.alert(t('common.error'), t('send.enterRecipient'));
      return;
    }
    if (UTXO_ADDRESS_COINS.includes(coin) && addressProblem(coin, recipient)) {
      Alert.alert(t('common.error'), t('send.invalidAddress', {ticker: config.ticker}));
      return;
    }
    if (!amount.trim() || parseFloat(amount) <= 0) {
      Alert.alert(t('common.error'), t('send.enterValidAmount'));
      return;
    }
    if (isWatchOnly) {
      if (!canSignWithSafe(coin)) {
        Alert.alert(t('common.error'), t('send.safeNotSignable', {ticker: config.ticker}));
        return;
      }
      await startSafeSign();
      return;
    }

    // Show password confirmation modal
    setPassword('');
    setShowPasswordModal(true);
  };

  /** Picks the coins and shows the unsigned request for Safe. */
  const startSafeSign = async () => {
    setLoading(true);
    try {
      const amountStr = amount.trim();
      if (!isUtxo) {
        // ETH, USDT, USDC: no coins to pick; nonce and gas instead.
        await startSafeSignEth(amountStr);
        return;
      }
      // BTC: the sender is the bc1q… address; coins of the classic 1… address of the
      // same key are listed too, and go to Safe with their previous TXs.
      const fromAddress = senderAddress();
      const utxos = maxPlan ? maxPlan.utxos : await fetchUtxos(coin, fromAddress, amountStr);
      if (!utxos || utxos.length === 0) {
        throw new Error(t('send.noCash'));
      }
      let built = buildSafeRequest({
        coin,
        fromAddress,
        toAddress: recipient.trim(),
        amountSats: parseAmountSats(amountStr, coin),
        satPerByte: effectiveFeeRate,
        utxos: utxos.map((u: any) => ({txid: u.txid, vout: u.vout, value: u.value, scriptPubKey: u.scriptPubKey})),
      });
      if (built.needPrevTxs.length > 0) {
        const prevTxs: Record<string, string> = {};
        for (const txid of built.needPrevTxs) prevTxs[txid] = await fetchRawTx(coin, txid);
        built = attachPrevTxs(built, prevTxs);
      }
      setSignedParts([]);
      const pay = built.request.outputs[0];
      setSafeRequest({json: built.json, payTo: pay.owner, payAmount: String(pay.value), utxo: built});
    } catch (err: any) {
      Alert.alert(t('send.sendFailed'), err.message);
    } finally {
      setLoading(false);
    }
  };

  /**
   * ETH, USDT or USDC: the unsigned EIP-1559 TX for Safe, with this moment's nonce and gas.
   * The balance must cover the amount and the most the gas can cost (in ETH, for tokens too).
   */
  const startSafeSignEth = async (amountStr: string) => {
    const fromAddress = balance.address;
    const amountRaw = parseAmountRaw(amountStr, coin);
    const params = await fetchEthTxParams(coin, fromAddress);
    const built = buildSafeEthRequest({coin, fromAddress, toAddress: recipient.trim(), amount: amountRaw, ...params});
    const ethBalance = BigInt(balances[CoinType.ETH]?.balanceRaw || '0');
    const short =
      coin === CoinType.ETH
        ? amountRaw + built.maxFee > ethBalance
        : amountRaw > BigInt(balance.balanceRaw || '0') || built.maxFee > ethBalance;
    if (short) throw new Error(t('send.insufficientFunds'));
    setSignedParts([]);
    setSafeRequest({
      json: built.json,
      payTo: toChecksumAddress(recipient.trim()),
      payAmount: amountRaw.toString(),
      eth: built,
    });
  };

  /** Whether joined signed-TX text is one whole TX of the request's kind. */
  const isWholeSigned = (hex: string) =>
    safeRequest?.eth ? isWholeSignedEthTx(hex) : joinSignedParts([hex]).complete;

  const closeSafeSign = () => {
    setSafeRequest(null);
    setSignedParts([]);
    setShowSignedScanner(false);
    setShowPasteSigned(false);
    setSignedReady(null);
    setSignError(null);
  };

  /** One scanned code of Safe's signed TX; checks and offers to broadcast once whole. */
  const handleSignedScanned = (value: string) => {
    setShowSignedScanner(false);
    acceptSignedParts([value]);
  };

  // Safe's "Copy Result" gives the whole signed TX; one code's text also works.
  const handlePastedSigned = (hex: string) => {
    setShowPasteSigned(false);
    acceptSignedParts([hex]);
  };

  /** Adds signed-TX text (a scan, a paste, or codes read from images) and checks it once whole. */
  const acceptSignedParts = (values: string[]) => {
    if (!safeRequest) return;
    setSignError(null);
    const added = values.map(v => v.replace(/\s+/g, '')).filter(v => v.length > 0);
    if (added.length === 0 || added.some(v => !/^[0-9a-fA-F]+$/.test(v))) {
      setSignError(t('send.safeNotHex'));
      return;
    }
    // After a whole TX (checked, or refused at the prompt) a new scan starts over.
    const previous = joinSignedParts(signedParts, isWholeSigned).complete ? [] : signedParts;
    const parts = [...previous, ...added];
    // Images may be picked in any order; scans and pastes keep theirs.
    const joined = orderSignedParts(parts, isWholeSigned);
    if (!joined.complete) {
      setSignedParts(parts);
      return;
    }
    // The fee: exact on UTXO chains; on ETH the most the gas can cost, in wei.
    let checked: {fee: string};
    try {
      if (safeRequest.eth) {
        checkSignedEthTx(joined.hex, safeRequest.eth.request);
        checked = {fee: safeRequest.eth.maxFee.toString()};
      } else if (safeRequest.dealer) {
        checked = {fee: String(checkSignedPayout(joined.hex, safeRequest.dealer).fee)};
      } else {
        const u = safeRequest.utxo!;
        checked = {fee: String(checkSignedTx(joined.hex, u.request, coin, u.maxFee).fee)};
      }
    } catch (err: any) {
      setSignedParts([]);
      setSignError(t('send.safeMismatch', {reason: err.message}));
      return;
    }
    // Kept as one whole TX, so the next scan knows this set is finished.
    setSignedParts([joined.hex]);
    setSignedReady({hex: joined.hex, fee: checked.fee});
  };

  /** A dealer payout request from the MySwap engine: checked, then shown to Safe as it is. */
  const handlePastedPayout = (text: string) => {
    setShowPastePayout(false);
    try {
      const dealer = parsePayout(text, {coin, address: balance.address});
      setSignedParts([]);
      setSignError(null);
      setSafeRequest({json: dealer.json, payTo: dealer.pay.to, payAmount: String(dealer.pay.value), dealer});
    } catch (err: any) {
      Alert.alert(t('common.error'), t('send.payoutRefused', {reason: err.message}));
    }
  };

  /** A TX already signed in Safe: checked against this key's unspent coins, then shown whole. */
  const handlePastedBroadcast = async (hex: string) => {
    setShowPasteBroadcast(false);
    setLoading(true);
    try {
      const coins = await fetchUtxos(coin, balance.address, '');
      const review = reviewSignedTx(hex, {coin, address: balance.address, coins});
      const pay = review.outputs.find(o => !o.self) ?? review.outputs[0];
      setSignedParts([]);
      setSignError(null);
      setSafeRequest({json: '', payTo: pay.to, payAmount: String(review.sent), imported: review});
      setSignedReady({hex: hex.replace(/\s+/g, ''), fee: String(review.fee)});
    } catch (err: any) {
      Alert.alert(t('common.error'), t('send.broadcastRefused', {reason: err.message}));
    } finally {
      setLoading(false);
    }
  };

  const broadcastSigned = async (rawHex: string, fee: string) => {
    if (!safeRequest) return;
    if (broadcasting) return;
    setSignedReady(null);
    setSignError(null);
    setLoading(true);
    setBroadcasting(true);
    try {
      const txid = await broadcastRaw(coin, rawHex);
      addPendingTx({
        txid,
        coin,
        fromAddress: balance.address,
        toAddress: safeRequest.payTo,
        amount: safeRequest.payAmount,
        // ETH: the gas actually used is known only once mined; the balance refresh shows it.
        fee: safeRequest.eth ? '0' : fee,
        timestamp: Date.now(),
        balanceAtSend: balance.balanceRaw,
      });
      closeSafeSign();
      // After the modals have gone, so nothing covers it.
      setTimeout(() => {
        Alert.alert(t('send.transactionSent'), t('send.txid', {txid}), [
          {text: t('common.ok'), onPress: () => navigation.goBack()},
        ]);
      }, 400);
    } catch (err: any) {
      // Back to the prompt with the error: Broadcast is one tap to try again.
      setSignError(`${t('send.sendFailed')}: ${err.message}`);
      setSignedReady({hex: rawHex, fee});
    } finally {
      setLoading(false);
      setBroadcasting(false);
    }
  };

  const handleConfirmSend = async () => {
    if (!password.trim()) {
      Alert.alert(t('common.error'), t('send.enterPassword'));
      return;
    }

    // Verify password matches the current account
    if (!currentAccount || !verifyPassword(password, currentAccount.id)) {
      Alert.alert(t('common.error'), t('send.incorrectPassword'));
      return;
    }

    setShowPasswordModal(false);
    setLoading(true);
    try {
      const amountStr = amount.trim();
      const result = await sendTransaction({
        coin,
        fromAddress: balance.address,
        toAddress: recipient.trim(),
        amount: amountStr,
        privateKey: activeKey!.privateKey!,
        feeRate: isUtxo ? effectiveFeeRate : undefined,
        utxos: maxPlan?.utxos,
      });

      // Add as pending TX for optimistic UI update
      const decimals = config.decimals;
      const parts = amountStr.split('.');
      const intPart = parts[0] || '0';
      let fracPart = parts[1] || '';
      fracPart = fracPart.padEnd(decimals, '0').slice(0, decimals);
      const rawAmount = intPart + fracPart;

      addPendingTx({
        txid: result.txid,
        coin,
        fromAddress: balance.address,
        toAddress: recipient.trim(),
        amount: rawAmount,
        fee: isUtxo ? estFeeRaw : '0', // estimate for UTXO; exact fee depends on inputs selected
        timestamp: Date.now(),
        balanceAtSend: balance.balanceRaw,
      });

      Alert.alert(
        t('send.transactionSent'),
        t('send.txid', {txid: result.txid}),
        [{text: t('common.ok'), onPress: () => navigation.goBack()}],
      );
    } catch (err: any) {
      Alert.alert(t('send.sendFailed'), err.message);
    } finally {
      setLoading(false);
      setPassword('');
    }
  };

  return (
    <ScrollView style={styles.container}>
      <View style={[styles.header, {backgroundColor: color + '15'}]}>
        <Text style={styles.coinName}>
          {t('send.sendCoin', {name: config.name})}
        </Text>
        <Text style={styles.balance}>
          {t('send.available', {
            balance: formatCoinBalance(balance.balanceRaw, coin),
            ticker: config.ticker,
          })}
        </Text>
      </View>

      <View style={styles.form}>
        <Text style={styles.label}>{t('send.recipientAddress')}</Text>
        <View style={styles.inputRow}>
          <TextInput
            style={[styles.input, styles.monoInput, styles.inputFlex]}
            value={recipient}
            onChangeText={setRecipient}
            placeholder={t('send.enterAddress', {ticker: config.ticker})}
            placeholderTextColor={colors.textLight}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <TouchableOpacity
            style={styles.scanButton}
            onPress={() => setShowScanner(true)}
            accessibilityLabel={t('scanner.title')}>
            <QrScanIcon size={24} color={color} />
          </TouchableOpacity>
        </View>

        <View style={styles.amountHeader}>
          <Text style={styles.label}>{t('send.amountLabel', {ticker: config.ticker})}</Text>
          <TouchableOpacity
            style={[styles.maxButton, {borderColor: color}]}
            onPress={handleMax}
            disabled={loading}>
            <Text style={[styles.maxButtonText, {color}]}>{t('send.max')}</Text>
          </TouchableOpacity>
        </View>
        <TextInput
          style={styles.input}
          value={amount}
          onChangeText={v => {
            setMaxPool(null);
            setAmount(v);
          }}
          placeholder="0.00"
          placeholderTextColor={colors.textLight}
          keyboardType="decimal-pad"
        />
        {maxPlan && (
          <View style={styles.maxNoteBox}>
            <Text style={styles.maxNote}>
              {t('send.maxNote', {
                count: maxPlan.utxos.length,
                total: formatCoinBalance(String(maxPlan.amountSats + maxPlan.fee), coin),
                fee: formatCoinBalance(String(maxPlan.fee), coin),
                ticker: config.ticker,
              })}
            </Text>
            {maxPlan.small.count > 0 && (
              <Text style={styles.maxNote}>
                {t('send.maxSmall', {
                  count: maxPlan.small.count,
                  value: formatCoinBalance(String(maxPlan.small.value), coin),
                  ticker: config.ticker,
                })}
              </Text>
            )}
            {maxPlan.over.count > 0 && (
              <Text style={styles.maxNote}>
                {t('send.maxOver', {
                  count: maxPlan.over.count,
                  value: formatCoinBalance(String(maxPlan.over.value), coin),
                  ticker: config.ticker,
                  max: MAX_SEND_INPUTS,
                })}
              </Text>
            )}
            {String(maxPlan.listedTotal) !== balance.balanceRaw && (
              <Text style={styles.maxNote}>
                {t(BigInt(maxPlan.listedTotal) > BigInt(balance.balanceRaw || '0') ? 'send.maxListedMore' : 'send.maxListed', {
                  listed: formatCoinBalance(String(maxPlan.listedTotal), coin),
                  balance: formatCoinBalance(balance.balanceRaw, coin),
                  ticker: config.ticker,
                })}
              </Text>
            )}
          </View>
        )}

        {isUtxo && (
          <View style={styles.feeInfo}>
            <View style={styles.feeHeader}>
              <Text style={styles.feeLabel}>{t('send.feeRate')}</Text>
              <TouchableOpacity onPress={() => setShowAdvancedFee(v => !v)}>
                <Text style={[styles.feeAdvancedToggle, {color}]}>{t('send.feeAdvanced')}</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.feeValue}>
              {effectiveFeeRate}/byte · {t('send.feeEstimate', {
                fee: formatCoinBalance(estFeeRaw, coin),
                ticker: config.ticker,
              })}
            </Text>

            {showAdvancedFee ? (
              <>
                <Text style={styles.feeCustomLabel}>{t('send.feeCustomLabel')}</Text>
                <TextInput
                  style={styles.feeRateInput}
                  value={feeRateInput}
                  onChangeText={v => setFeeRateInput(v.replace(/[^0-9]/g, ''))}
                  placeholder={String(defaultFeeRate)}
                  placeholderTextColor={colors.textLight}
                  keyboardType="number-pad"
                />
                <Text style={styles.feeMinNote}>{t('send.feeMinNote', {min: minFeeRate})}</Text>
              </>
            ) : (
              <Text style={styles.feeMinNote}>{t('send.feeUsesDefault')}</Text>
            )}
          </View>
        )}

        <TouchableOpacity
          style={[styles.button, {backgroundColor: color}, loading && styles.buttonDisabled]}
          onPress={handleSend}
          disabled={loading}>
          {loading ? (
            <ActivityIndicator color={colors.white} />
          ) : (
            <Text style={styles.buttonText}>
              {isWatchOnly ? t('send.safeSign') : t('send.sendTicker', {ticker: config.ticker})}
            </Text>
          )}
        </TouchableOpacity>
        {isWatchOnly && (coin === CoinType.FCH || coin === CoinType.BCH) && (
          <TouchableOpacity
            style={styles.payoutLink}
            disabled={loading}
            onPress={() => setShowPastePayout(true)}>
            <Text style={[styles.payoutLinkText, {color}]}>{t('send.payoutImport')}</Text>
          </TouchableOpacity>
        )}
        {isWatchOnly && (coin === CoinType.FCH || coin === CoinType.BCH) && (
          <TouchableOpacity
            style={styles.payoutLink}
            disabled={loading}
            onPress={() => setShowPasteBroadcast(true)}>
            <Text style={[styles.payoutLinkText, {color}]}>{t('send.broadcastImport')}</Text>
          </TouchableOpacity>
        )}
      </View>

      <QrScannerModal
        visible={showScanner}
        onClose={() => setShowScanner(false)}
        onScanned={value => setRecipient(addressFromScan(value))}
      />

      <SafeSignModal
        visible={!!safeRequest && !showSignedScanner && !showPasteSigned && !broadcasting && !signedReady}
        chunks={safeRequest ? qrChunks(safeRequest.json) : []}
        text={safeRequest?.json ?? ''}
        scannedParts={joinSignedParts(signedParts, isWholeSigned).complete ? 0 : signedParts.length}
        error={signError}
        color={color}
        onScanSigned={() => setShowSignedScanner(true)}
        onPasteSigned={() => setShowPasteSigned(true)}
        onClose={closeSafeSign}
      />

      <Modal
        visible={!!safeRequest && !!signedReady && !broadcasting}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (safeRequest?.imported) return closeSafeSign();
          setSignedReady(null);
          setSignError(null);
        }}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>{t('send.safeConfirmTitle')}</Text>
            {safeRequest && signedReady && (
              <>
                <PaymentHighlight
                  amount={`${formatCoinBalance(safeRequest.payAmount, coin)} ${config.ticker}`}
                  to={safeRequest.payTo}
                  color={color}
                />
                {safeRequest.imported?.outputs.map((o, i) => (
                  <Text key={i} style={styles.modalDesc} selectable>
                    {`${formatCoinBalance(String(o.value), coin)} ${config.ticker} → ${o.to}`}
                    {o.self ? ` (${t('send.broadcastChange')})` : ''}
                  </Text>
                ))}
                {safeRequest.imported?.data !== undefined && (
                  <Text style={styles.modalDesc} selectable>
                    {t('send.broadcastData', {data: safeRequest.imported.data})}
                  </Text>
                )}
                {safeRequest.dealer && (
                  <Text style={styles.modalDesc} selectable>
                    {t('send.payoutReference', {reference: safeRequest.dealer.reference})}
                  </Text>
                )}
                {signError && (
                  <>
                    <Text style={styles.broadcastError}>{signError}</Text>
                    {safeRequest.eth && <Text style={styles.modalDesc}>{t('send.safeBroadcastAgain')}</Text>}
                  </>
                )}
                <Text style={styles.modalDesc}>
                  {safeRequest.eth
                    ? t('send.safeConfirmEthFee', {fee: formatCoinBalance(signedReady.fee, CoinType.ETH)})
                    : t('send.safeConfirmFee', {
                        fee: formatCoinBalance(signedReady.fee, coin),
                        ticker: config.ticker,
                      })}
                </Text>
              </>
            )}
            <TouchableOpacity
              style={[styles.button, {backgroundColor: color}]}
              onPress={() => signedReady && broadcastSigned(signedReady.hex, signedReady.fee)}>
              <Text style={styles.buttonText}>{t('send.safeBroadcast')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.confirmCancel}
              onPress={() => {
                // A pasted TX has no request to go back to.
                if (safeRequest?.imported) return closeSafeSign();
                setSignedReady(null);
                setSignError(null);
              }}>
              <Text style={styles.confirmCancelText}>{t('common.cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={broadcasting} transparent animationType="fade" onRequestClose={() => {}}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, styles.waitingBox]}>
            <ActivityIndicator size="large" color={color} />
            <Text style={styles.waitingText}>{t('send.safeBroadcasting')}</Text>
          </View>
        </View>
      </Modal>

      <PasteSignedModal
        kind="payout"
        visible={showPastePayout}
        color={color}
        onSubmit={handlePastedPayout}
        onClose={() => setShowPastePayout(false)}
      />

      <PasteSignedModal
        kind="broadcast"
        visible={showPasteBroadcast}
        color={color}
        onSubmit={handlePastedBroadcast}
        onClose={() => setShowPasteBroadcast(false)}
      />

      <PasteSignedModal
        visible={!!safeRequest && showPasteSigned}
        color={color}
        onSubmit={handlePastedSigned}
        onClose={() => setShowPasteSigned(false)}
      />

      <QrScannerModal
        visible={showSignedScanner}
        onClose={() => setShowSignedScanner(false)}
        onScanned={handleSignedScanned}
        onImages={values => {
          setShowSignedScanner(false);
          acceptSignedParts(values);
        }}
      />

      <Modal
        visible={passwordModalShown}
        transparent
        animationType="fade"
        onRequestClose={() => setShowPasswordModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>{t('send.confirmPassword')}</Text>
            {coin === CoinType.FCH ? (
              <>
                <Text style={styles.modalDesc}>
                  {t('send.sendTo', {amount, ticker: config.ticker})}
                </Text>
                <Text style={styles.modalAddress} numberOfLines={2}>
                  {recipient}
                </Text>
              </>
            ) : (
              <PaymentHighlight amount={`${amount.trim()} ${config.ticker}`} to={recipient.trim()} color={color} />
            )}
            {isUtxo && coin !== CoinType.FCH && (
              <Text style={styles.modalDesc}>
                {t('send.payFeeEstimate', {fee: formatCoinBalance(estFeeRaw, coin), ticker: config.ticker})}
              </Text>
            )}
            <TextInput
              style={styles.modalInput}
              value={password}
              onChangeText={setPassword}
              placeholder={t('send.passwordPlaceholder')}
              placeholderTextColor={colors.textLight}
              secureTextEntry
              autoFocus
              onSubmitEditing={handleConfirmSend}
            />
            <TouchableOpacity
              style={[styles.modalSendButton, {backgroundColor: color}]}
              onPress={handleConfirmSend}>
              <Text style={styles.modalSendButtonText}>{t('send.confirmSend')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.modalCancelButton}
              onPress={() => {
                setShowPasswordModal(false);
                setPassword('');
              }}>
              <Text style={styles.modalCancelText}>{t('common.cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  broadcastError: {
    color: colors.error,
    fontSize: fontSize.md,
    textAlign: 'center',
    marginBottom: spacing.sm,
  },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    padding: spacing.lg,
    alignItems: 'center',
  },
  coinName: {
    fontSize: fontSize.xl,
    fontWeight: 'bold',
    color: colors.text,
  },
  balance: {
    fontSize: fontSize.md,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },
  form: {
    padding: spacing.lg,
  },
  amountHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  maxButton: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 2,
    marginBottom: spacing.sm,
  },
  maxButtonText: {
    fontSize: fontSize.sm,
    fontWeight: '600',
  },
  maxNoteBox: {
    marginTop: -spacing.sm,
    marginBottom: spacing.md,
  },
  maxNote: {
    fontSize: fontSize.sm,
    color: colors.textLight,
    marginBottom: 2,
  },
  label: {
    fontSize: fontSize.md,
    color: colors.text,
    marginBottom: spacing.sm,
    fontWeight: '600',
  },
  payoutLink: {
    alignItems: 'center',
    paddingVertical: spacing.md,
  },
  payoutLinkText: {
    fontSize: fontSize.md,
    fontWeight: '600',
  },
  confirmCancel: {
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  confirmCancelText: {
    color: colors.textSecondary,
    fontSize: fontSize.md,
  },
  waitingBox: {
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xl,
  },
  waitingText: {
    fontSize: fontSize.md,
    color: colors.text,
    textAlign: 'center',
  },
  input: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: spacing.md,
    fontSize: fontSize.lg,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.lg,
  },
  monoInput: {
    fontFamily: 'monospace',
    fontSize: fontSize.sm,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  inputFlex: {
    flex: 1,
    // Match the scan button so the two line up regardless of font metrics.
    minHeight: 48,
  },
  scanButton: {
    marginLeft: spacing.sm,
    marginBottom: spacing.lg,
    minHeight: 48,
    minWidth: 48,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  feeInfo: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: spacing.md,
    marginBottom: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  feeHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  feeLabel: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
  },
  feeAdvancedToggle: {
    fontSize: fontSize.sm,
    fontWeight: '600',
  },
  feeValue: {
    fontSize: fontSize.md,
    color: colors.text,
  },
  feeCustomLabel: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    marginTop: spacing.md,
    marginBottom: spacing.xs,
  },
  feeRateInput: {
    backgroundColor: colors.background,
    borderRadius: 8,
    padding: spacing.sm,
    fontSize: fontSize.md,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.border,
    fontFamily: 'monospace',
  },
  feeMinNote: {
    fontSize: fontSize.xs,
    color: colors.textLight,
    marginTop: spacing.xs,
    lineHeight: 16,
  },
  button: {
    borderRadius: 12,
    padding: spacing.md,
    alignItems: 'center',
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: colors.white,
    fontSize: fontSize.lg,
    fontWeight: '600',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.lg,
  },
  modalContent: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: spacing.xl,
    width: '100%',
    maxWidth: 360,
  },
  modalTitle: {
    fontSize: fontSize.xl,
    fontWeight: 'bold',
    color: colors.text,
    marginBottom: spacing.md,
  },
  modalDesc: {
    fontSize: fontSize.md,
    color: colors.textSecondary,
    marginBottom: spacing.xs,
  },
  payBox: {
    borderWidth: 2,
    borderRadius: 10,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  payLabel: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
  },
  payLabelGap: {
    marginTop: spacing.sm,
  },
  payAmount: {
    fontSize: 24,
    fontWeight: 'bold',
    color: colors.text,
  },
  payAddress: {
    fontSize: fontSize.md,
    fontFamily: 'monospace',
    fontWeight: 'bold',
    color: colors.text,
  },
  modalAddress: {
    fontSize: fontSize.sm,
    fontFamily: 'monospace',
    color: colors.text,
    marginBottom: spacing.lg,
  },
  modalInput: {
    backgroundColor: colors.background,
    borderRadius: 12,
    padding: spacing.md,
    fontSize: fontSize.lg,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.md,
  },
  modalSendButton: {
    borderRadius: 12,
    padding: spacing.md,
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  modalSendButtonText: {
    color: colors.white,
    fontSize: fontSize.lg,
    fontWeight: '600',
  },
  modalCancelButton: {
    padding: spacing.md,
    alignItems: 'center',
  },
  modalCancelText: {
    color: colors.primary,
    fontSize: fontSize.md,
    fontWeight: '600',
  },
});
