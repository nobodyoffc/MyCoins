import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Audit,
  Credit,
  Dealer,
  demoHallId,
  Directory,
  Network,
  baseUnits,
  preview,
  Preview,
  SwapHallReader,
} from '../api/swap-hall';
import { useT } from '../i18n';
import { colors, fontSize, spacing } from '../utils/theme';

const reader = new SwapHallReader();

function units(amount: number, network: Network) {
  const digits = String(amount).padStart(9, '0');
  const fraction = digits.slice(-8).replace(/0+$/, '');
  return digits.slice(0, -8) + (fraction ? '.' + fraction : '') + ' ' + network;
}

function PaymentCheck({
  dealer,
  network,
}: {
  dealer: Dealer;
  network: Network;
}) {
  const t = useT();
  const [amount, setAmount] = useState('');
  const [result, setResult] = useState<Preview | 'BAD'>();
  const out: Network = network === 'FCH' ? 'BCH' : 'FCH';
  function check() {
    const value = baseUnits(amount);
    setResult(value === undefined ? 'BAD' : preview(dealer, network, value));
  }
  let message: string | undefined;
  let warn = true;
  if (result === 'BAD') {
    message = t('swapHall.badAmount');
  } else if (result?.outcome === 'DUST') {
    message = t('swapHall.DUST');
  } else if (result?.outcome === 'REFUND') {
    message = t('swapHall.' + result.reason, {
      min: units(dealer[network].minInput, network),
      refund: units(result.refund, network),
      limit: units(result.limit ?? 0, out),
    });
  } else if (result?.outcome === 'SWAP') {
    message = t('swapHall.SWAP', {
      net: units(result.net, out),
      fee: units(dealer[out].payoutFee, out),
    });
    if (result.nearLimit) {
      message +=
        ' ' +
        t('swapHall.nearLimit', {
          limit: units(result.limit, out),
          refund: units(
            baseUnits(amount)! - dealer[network].refundFee,
            network,
          ),
        });
    } else {
      warn = false;
    }
  }
  return (
    <>
      <Text style={styles.label}>{t('swapHall.check')}</Text>
      <TextInput
        style={styles.input}
        value={amount}
        keyboardType="decimal-pad"
        placeholder={t('swapHall.amount', { network })}
        accessibilityLabel={t('swapHall.amount', { network })}
        placeholderTextColor={colors.textSecondary}
        onChangeText={value => {
          setAmount(value);
          setResult(undefined);
        }}
      />
      <TouchableOpacity
        accessibilityRole="button"
        style={styles.button}
        onPress={check}
      >
        <Text style={styles.action}>{t('swapHall.checkAmount')}</Text>
      </TouchableOpacity>
      {message && (
        <Text style={warn ? styles.warning : styles.body}>{message}</Text>
      )}
    </>
  );
}

function Payment({
  credit,
  directory,
  dealer,
}: {
  credit: Credit;
  directory: Directory;
  dealer: Dealer;
}) {
  const t = useT();
  const { charges, network } = credit;
  const [audit, setAudit] = useState<Audit>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function verify() {
    setBusy(true);
    setError(false);
    setAudit(undefined);
    try {
      setAudit(await reader.audit(directory, dealer, credit));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={styles.detail}>
      <Text style={styles.heading}>
        {t('swapHall.' + credit.status)} · {units(credit.amount, network)}
      </Text>
      <Text selectable style={styles.body}>
        {credit.id}
      </Text>
      {charges && (
        <>
          <Text style={styles.label}>{t('swapHall.estimate')}</Text>
          <Text style={styles.body}>
            {t('swapHall.swap')} {units(charges.swap, network)}
          </Text>
          <Text style={styles.body}>
            {t('swapHall.hall')} {units(charges.hall, network)}
          </Text>
          <Text style={styles.body}>
            {t('swapHall.refund')} {units(charges.refund, network)}
          </Text>
          <Text style={styles.label}>{t('swapHall.markers')}</Text>
          <Text selectable style={styles.body}>
            {t('swapHall.pay')} {charges.payReference}
          </Text>
          <Text selectable style={styles.body}>
            {t('swapHall.hold')} {charges.holdReference}
          </Text>
          <Text selectable style={styles.body}>
            {t('swapHall.returned')} {charges.refundReference}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            disabled={busy}
            style={styles.button}
            onPress={verify}
          >
            <Text style={styles.action}>{t('swapHall.audit')}</Text>
          </TouchableOpacity>
          {busy && <ActivityIndicator color={colors.primary} />}
          {error && (
            <Text style={styles.error}>{t('swapHall.auditError')}</Text>
          )}
          {audit && (
            <>
              <Text style={styles.heading}>
                {t('swapHall.' + audit.status)}
              </Text>
              <Text style={styles.body}>{t('swapHall.' + audit.stage)}</Text>
              {audit.payerKey && (
                <Text selectable style={styles.body}>
                  {t('swapHall.payer')} {audit.payerKey}
                </Text>
              )}
              {audit.revision && (
                <Text selectable style={styles.body}>
                  {t('swapHall.revision')} {audit.revision}
                </Text>
              )}
              {audit.links.map(link => (
                <Text key={link.action} selectable style={styles.body}>
                  {t(
                    'swapHall.' +
                      (link.action === 'refund' ? 'returned' : link.action),
                  )}{' '}
                  {units(link.amount, link.network)} {link.txid}
                </Text>
              ))}
              <Text style={styles.warning}>{t('swapHall.auditNote')}</Text>
            </>
          )}
        </>
      )}
    </View>
  );
}

export function SwapHallScreen() {
  const t = useT();
  const list = useRef<FlatList<Credit>>(null);
  const [hall, setHall] = useState(demoHallId);
  const [directory, setDirectory] = useState<Directory>();
  const [selected, setSelected] = useState<{
    dealer: Dealer;
    history: Credit[];
  }>();
  const [network, setNetwork] = useState<Network>('FCH');
  const [txid, setTxid] = useState('');
  const [credits, setCredits] = useState<Credit[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function read(work: () => Promise<void>) {
    if (busy) {
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      await work();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  function discover() {
    read(async () => {
      const result = await reader.directory(hall.trim().toLowerCase());
      setDirectory(result);
      setSelected(undefined);
      setCredits(undefined);
    });
  }

  function select(dealer: Dealer) {
    if (directory) {
      read(async () => {
        const history = await reader.history(directory, dealer);
        setSelected({ dealer, history });
        setCredits(undefined);
        setTxid('');
      });
    }
  }

  function lookup(net: Network, id: string) {
    if (busy || !directory || !selected) {
      return;
    }
    setNetwork(net);
    setTxid(id);
    setCredits(undefined);
    list.current?.scrollToOffset({ offset: 0 });
    read(async () => {
      const result = await reader.payment(
        directory,
        selected.dealer,
        net,
        id.trim().toLowerCase(),
        selected.history,
      );
      setCredits(result);
    });
  }

  return (
    <SafeAreaView edges={['bottom']} style={styles.container}>
      <FlatList
        ref={list}
        data={selected?.history ?? []}
        keyExtractor={row => row.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <>
            <Text style={styles.warning}>{t('swapHall.warning')}</Text>
            <Text style={styles.label}>
              {t('swapHall.hallId')} · 127.0.0.1:8787
            </Text>
            <TextInput
              style={styles.input}
              value={hall}
              editable={!busy}
              accessibilityLabel={t('swapHall.hallId')}
              autoCorrect={false}
              autoCapitalize="none"
              onChangeText={value => {
                setHall(value);
                setDirectory(undefined);
                setSelected(undefined);
                setCredits(undefined);
                setFailed(false);
              }}
            />
            <TouchableOpacity
              accessibilityRole="button"
              style={styles.button}
              disabled={busy}
              onPress={discover}
            >
              <Text style={styles.action}>{t('swapHall.read')}</Text>
            </TouchableOpacity>
            {busy && <ActivityIndicator color={colors.primary} />}
            {failed && <Text style={styles.error}>{t('swapHall.failed')}</Text>}
            {directory && (
              <>
                <Text style={styles.heading}>
                  {t('swapHall.' + directory.mode)}
                </Text>
                <Text style={styles.body}>
                  {new Date(directory.checkedAt * 1000).toLocaleString()}
                </Text>
                <Text style={styles.body}>
                  FCH #{directory.tips.FCH.height} · BCH #
                  {directory.tips.BCH.height}
                </Text>
                <Text style={styles.label}>{t('swapHall.dealer')}</Text>
                {directory.dealers.map(d => (
                  <TouchableOpacity
                    key={d.sid}
                    accessibilityRole="button"
                    disabled={busy}
                    accessibilityState={{
                      selected: d.sid === selected?.dealer.sid,
                    }}
                    style={[
                      styles.card,
                      d.sid === selected?.dealer.sid && styles.active,
                    ]}
                    onPress={() => select(d)}
                  >
                    <Text style={styles.heading}>FCH ⇄ BCH · {d.owner}</Text>
                    <Text style={styles.body}>{d.sid}</Text>
                    <Text style={styles.label}>{t('swapHall.reserves')}</Text>
                    <Text style={styles.body}>
                      {units(d.FCH.reserve, 'FCH')} /{' '}
                      {units(d.BCH.reserve, 'BCH')}
                    </Text>
                    <Text style={styles.body}>
                      {t('swapHall.terms', {
                        swap: d.swapBps,
                        hall: d.hallBps,
                      })}
                    </Text>
                  </TouchableOpacity>
                ))}
              </>
            )}
            {selected && (
              <>
                <Text selectable style={styles.body}>
                  {t('swapHall.revision')} {selected.dealer.revision}
                </Text>
                <Text style={styles.label}>{t('swapHall.network')}</Text>
                <View style={styles.row}>
                  {(['FCH', 'BCH'] as const).map(n => (
                    <TouchableOpacity
                      key={n}
                      accessibilityRole="button"
                      disabled={busy}
                      accessibilityState={{ selected: n === network }}
                      style={[styles.choice, n === network && styles.active]}
                      onPress={() => {
                        setNetwork(n);
                        setCredits(undefined);
                      }}
                    >
                      <Text style={styles.heading}>{n}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <PaymentCheck
                  key={selected.dealer.sid + network}
                  dealer={selected.dealer}
                  network={network}
                />
                <TextInput
                  style={styles.input}
                  value={txid}
                  editable={!busy}
                  placeholder={t('swapHall.txid')}
                  accessibilityLabel={t('swapHall.txid')}
                  placeholderTextColor={colors.textSecondary}
                  autoCorrect={false}
                  autoCapitalize="none"
                  onChangeText={value => {
                    setTxid(value);
                    setCredits(undefined);
                  }}
                />
                <TouchableOpacity
                  accessibilityRole="button"
                  disabled={busy}
                  style={styles.button}
                  onPress={() => lookup(network, txid)}
                >
                  <Text style={styles.action}>{t('swapHall.lookup')}</Text>
                </TouchableOpacity>
                {credits?.length === 0 && (
                  <Text style={styles.body}>{t('swapHall.unknown')}</Text>
                )}
                {directory &&
                  credits?.map(c => (
                    <Payment
                      key={directory.snapshotId + c.id}
                      credit={c}
                      directory={directory}
                      dealer={selected.dealer}
                    />
                  ))}
                <Text style={styles.label}>
                  {t('swapHall.history')} · {selected.history.length}
                </Text>
                {!selected.history.length && (
                  <Text style={styles.body}>{t('swapHall.empty')}</Text>
                )}
              </>
            )}
          </>
        }
        renderItem={({ item }) => (
          <TouchableOpacity
            disabled={busy}
            accessibilityRole="button"
            style={styles.card}
            onPress={() => lookup(item.network, item.txid)}
          >
            <Text style={styles.heading}>
              #{item.sequence} {units(item.amount, item.network)}
            </Text>
            <Text style={styles.body}>
              {t('swapHall.' + item.status)} · #{item.block.height}
            </Text>
            <Text style={styles.body}>
              {item.txid} / {item.output}
            </Text>
          </TouchableOpacity>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md },
  warning: { color: colors.primaryDark, fontSize: fontSize.md, lineHeight: 21 },
  label: {
    marginTop: spacing.md,
    marginBottom: spacing.xs,
    color: colors.text,
    fontWeight: '600',
  },
  input: {
    backgroundColor: colors.surface,
    borderRadius: 8,
    color: colors.text,
    padding: spacing.sm,
    minHeight: 48,
    fontSize: fontSize.md,
  },
  button: {
    backgroundColor: colors.primaryDark,
    alignItems: 'center',
    borderRadius: 10,
    padding: spacing.md,
    marginVertical: spacing.sm,
  },
  action: { color: colors.white, fontWeight: '600' },
  error: { color: colors.error, marginBottom: spacing.sm },
  heading: { color: colors.text, fontSize: fontSize.lg, fontWeight: '600' },
  body: {
    color: colors.textSecondary,
    fontSize: fontSize.md,
    marginTop: spacing.xs,
  },
  card: {
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderColor: colors.border,
    borderWidth: 1,
    marginBottom: spacing.sm,
  },
  detail: {
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: 12,
  },
  row: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.sm },
  choice: {
    flex: 1,
    alignItems: 'center',
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    borderRadius: 10,
  },
  active: { borderColor: colors.primary, backgroundColor: '#e9f2ff' },
});
