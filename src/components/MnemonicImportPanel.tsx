import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {colors, spacing, fontSize} from '../utils/theme';
import {useT} from '../i18n';
import {QrScanIcon} from './TabIcons';
import {QrScannerModal} from './QrScannerModal';
import {CoinType, pubKeyToAddress, pubKeyToBtcSegwitAddress} from '../crypto/address';
import {getPublicKey} from '../crypto/keys';
import {
  Bip39Error,
  bip32PathFor,
  bip32PrivateKey,
  formatBip32Path,
  mnemonicToEntropy,
  mnemonicToSeed,
  normalizeMnemonic,
  parseBip32Path,
  toEip55,
} from '../crypto/bip39';

/**
 * Add Key → Mnemonic: ports keys from another wallet's BIP39 phrase, as
 * Freer and Safe do. The user picks the path the old wallet used, pages
 * through its addresses shown the way that wallet showed them, and ticks the
 * ones to keep. Only the chains MyCoins handles are offered: a key from a
 * nested SegWit (3…), Taproot, LTC or TRX path would hold funds MyCoins can't
 * see or spend; native SegWit (BIP84, bc1q…) is offered. The
 * phrase is never saved.
 */
type Coin = 'FID' | 'BTC' | 'bc1q' | 'BCH' | 'DOGE' | 'ETH';
const COINS: Coin[] = ['FID', 'BTC', 'bc1q', 'BCH', 'DOGE', 'ETH'];

const PRESETS: {key: string; template: string | null}[] = [
  {key: 'presetBtc', template: "m/44'/0'/0'/0/i"},
  {key: 'presetBtcSegwit', template: "m/84'/0'/0'/0/i"},
  {key: 'presetBch', template: "m/44'/145'/0'/0/i"},
  {key: 'presetDoge', template: "m/44'/3'/0'/0/i"},
  {key: 'presetEth', template: "m/44'/60'/0'/0/i"},
  {key: 'presetCustom', template: null},
];

const PAGE_SIZE = 10;
/** The last page still keeps every index below 2^31. */
const MAX_START = 0x80000000 - PAGE_SIZE;

function addressOf(pubKey: Uint8Array, coin: Coin): string {
  switch (coin) {
    case 'FID':
      return pubKeyToAddress(pubKey, CoinType.FCH);
    case 'BTC':
      return pubKeyToAddress(pubKey, CoinType.BTC);
    case 'bc1q':
      return pubKeyToBtcSegwitAddress(pubKey);
    case 'BCH':
      return pubKeyToAddress(pubKey, CoinType.BCH);
    case 'DOGE':
      return pubKeyToAddress(pubKey, CoinType.DOGE);
    case 'ETH':
      return toEip55(pubKeyToAddress(pubKey, CoinType.ETH));
  }
}

interface Props {
  onImport: (privKeys: Uint8Array[]) => Promise<void>;
}

export function MnemonicImportPanel({onImport}: Props) {
  const t = useT();
  const [phrase, setPhrase] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [presetIndex, setPresetIndex] = useState(0);
  const [customTemplate, setCustomTemplate] = useState("m/44'/0'/0'/0/i");
  const [coin, setCoin] = useState<Coin>('FID');
  const [start, setStart] = useState(0);
  const [picks, setPicks] = useState<string[]>([]);
  const [rows, setRows] = useState<{path: string; address: string}[]>([]);
  const [pathError, setPathError] = useState<string | null>(null);
  const [jumpTo, setJumpTo] = useState('');
  const [scanning, setScanning] = useState(false);
  const [working, setWorking] = useState(false);
  // The last seed and what it came from, so paging skips PBKDF2.
  const seedCache = useRef<{key: string; seed: Uint8Array} | null>(null);

  const normalized = normalizeMnemonic(phrase);
  const template = PRESETS[presetIndex].template ?? customTemplate;

  const status = useMemo((): {valid: boolean; message: string | null} => {
    if (!normalized) {
      return {valid: false, message: null};
    }
    try {
      mnemonicToEntropy(normalized);
      return {
        valid: true,
        message: t('addKey.mnemonicValid', {n: normalized.split(' ').length}),
      };
    } catch (e) {
      const err = e as Bip39Error;
      switch (err.kind) {
        case 'unknownWord':
          return {
            valid: false,
            message: t('addKey.mnemonicUnknownWord', {word: err.detail}),
          };
        case 'wordCount':
          return {
            valid: false,
            message: t('addKey.mnemonicWordCount', {n: err.detail}),
          };
        case 'checksum':
          return {valid: false, message: t('addKey.mnemonicChecksum')};
        default:
          return {valid: false, message: null};
      }
    }
  }, [normalized, t]);

  const seedFor = async (p: string, pass: string): Promise<Uint8Array> => {
    const key = `${p}\u0000${pass}`;
    if (seedCache.current?.key === key) {
      return seedCache.current.seed;
    }
    seedCache.current?.seed.fill(0);
    const seed = await mnemonicToSeed(p, pass);
    seedCache.current = {key, seed};
    return seed;
  };

  // Drop the cached seed when the panel goes away.
  useEffect(
    () => () => {
      seedCache.current?.seed.fill(0);
    },
    [],
  );

  useEffect(() => {
    setPathError(null);
    if (!status.valid) {
      setRows([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const seed = await seedFor(normalized, passphrase);
        const page = [];
        for (let n = 0; n < PAGE_SIZE; n++) {
          const path = bip32PathFor(template, start + n);
          const priv = bip32PrivateKey(seed, path);
          const pub = getPublicKey(priv, true);
          priv.fill(0);
          page.push({
            path: formatBip32Path(path),
            address: addressOf(pub, coin),
          });
        }
        if (!cancelled) {
          setRows(page);
        }
      } catch (e: any) {
        if (!cancelled) {
          setRows([]);
          setPathError(e.message);
        }
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // seedFor reads only its arguments and the cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalized, passphrase, template, coin, start, status.valid]);

  // Another phrase or passphrase makes every path a different key: start over.
  const keyChanged = () => {
    setPicks([]);
    setStart(0);
  };

  const togglePick = (path: string) =>
    setPicks(p =>
      p.includes(path) ? p.filter(x => x !== path) : [...p, path],
    );

  const handleImport = async () => {
    if (!status.valid || picks.length === 0) {
      return;
    }
    setWorking(true);
    try {
      const seed = await seedFor(normalized, passphrase);
      const keys = picks.map(path =>
        bip32PrivateKey(seed, parseBip32Path(path)),
      );
      await onImport(keys);
    } catch (e: any) {
      Alert.alert(t('common.error'), e.message);
    } finally {
      setWorking(false);
    }
  };

  return (
    <View>
      <Text style={styles.label}>{t('addKey.mnemonicPhrase')}</Text>
      <View style={styles.inputRow}>
        <TextInput
          style={[styles.input, styles.inputFlex, styles.monoInput]}
          value={phrase}
          onChangeText={v => {
            setPhrase(v);
            keyChanged();
          }}
          placeholder={t('addKey.mnemonicPlaceholder')}
          placeholderTextColor={colors.textLight}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          // Keep the words out of the keyboard's learned dictionary.
          keyboardType="visible-password"
          importantForAutofill="no"
        />
        <TouchableOpacity
          style={styles.scanButton}
          onPress={() => setScanning(true)}
          accessibilityLabel={t('scanner.title')}
        >
          <QrScanIcon size={24} color={colors.primary} />
        </TouchableOpacity>
      </View>
      {status.message && (
        <Text
          style={[
            styles.status,
            {color: status.valid ? colors.success : colors.error},
          ]}
        >
          {status.message}
        </Text>
      )}

      <Text style={styles.label}>{t('addKey.mnemonicPassphrase')}</Text>
      <TextInput
        style={styles.input}
        value={passphrase}
        onChangeText={v => {
          setPassphrase(v);
          keyChanged();
        }}
        placeholder={t('addKey.mnemonicPassphrasePlaceholder')}
        placeholderTextColor={colors.textLight}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
      />

      <Text style={styles.label}>{t('addKey.mnemonicPath')}</Text>
      <View style={styles.chips}>
        {PRESETS.map((p, i) => (
          <TouchableOpacity
            key={p.key}
            style={[styles.chip, presetIndex === i && styles.chipActive]}
            onPress={() => {
              setPresetIndex(i);
              setStart(0);
            }}
          >
            <Text
              style={[
                styles.chipText,
                presetIndex === i && styles.chipTextActive,
              ]}
            >
              {t(`addKey.${p.key}`)}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      {PRESETS[presetIndex].template ? (
        <Text style={styles.pathText}>{PRESETS[presetIndex].template}</Text>
      ) : (
        <TextInput
          style={[styles.input, styles.monoInput]}
          value={customTemplate}
          onChangeText={setCustomTemplate}
          placeholder={t('addKey.mnemonicCustomPath')}
          placeholderTextColor={colors.textLight}
          autoCapitalize="none"
          autoCorrect={false}
        />
      )}
      {pathError && (
        <Text style={[styles.status, {color: colors.error}]}>{pathError}</Text>
      )}

      <Text style={styles.label}>{t('addKey.mnemonicShowAs')}</Text>
      <View style={styles.chips}>
        {COINS.map(c => (
          <TouchableOpacity
            key={c}
            style={[styles.chip, coin === c && styles.chipActive]}
            onPress={() => setCoin(c)}
          >
            <Text
              style={[styles.chipText, coin === c && styles.chipTextActive]}
            >
              {c}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {rows.map(row => {
        const picked = picks.includes(row.path);
        return (
          <TouchableOpacity
            key={row.path}
            style={styles.row}
            onPress={() => togglePick(row.path)}
            onLongPress={() => Clipboard.setString(row.address)}
          >
            <View style={[styles.checkbox, picked && styles.checkboxOn]}>
              {picked && <Text style={styles.checkmark}>✓</Text>}
            </View>
            <View style={styles.inputFlex}>
              <Text style={styles.address}>{row.address}</Text>
              <Text style={styles.rowPath}>{row.path}</Text>
            </View>
          </TouchableOpacity>
        );
      })}

      {rows.length > 0 && (
        <View style={styles.pager}>
          <TouchableOpacity
            disabled={start === 0}
            onPress={() => setStart(Math.max(0, start - PAGE_SIZE))}
          >
            <Text style={[styles.pagerButton, start === 0 && styles.disabled]}>
              {t('addKey.mnemonicPrev')}
            </Text>
          </TouchableOpacity>
          <Text style={styles.pageLabel}>{`#${start} – #${
            start + PAGE_SIZE - 1
          }`}</Text>
          <TouchableOpacity
            disabled={start >= MAX_START}
            onPress={() => setStart(Math.min(MAX_START, start + PAGE_SIZE))}
          >
            <Text style={styles.pagerButton}>{t('addKey.mnemonicNext')}</Text>
          </TouchableOpacity>
          <TextInput
            style={styles.jumpInput}
            value={jumpTo}
            onChangeText={v => setJumpTo(v.replace(/\D/g, '').slice(0, 10))}
            placeholder={t('addKey.mnemonicIndex')}
            placeholderTextColor={colors.textLight}
            keyboardType="number-pad"
          />
          <TouchableOpacity
            disabled={!jumpTo}
            onPress={() => {
              setStart(Math.min(MAX_START, Number(jumpTo)));
              setJumpTo('');
            }}
          >
            <Text style={[styles.pagerButton, !jumpTo && styles.disabled]}>
              {t('addKey.mnemonicGo')}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      <Text style={styles.note}>{t('addKey.mnemonicNote')}</Text>

      <TouchableOpacity
        style={[
          styles.button,
          (working || !status.valid || picks.length === 0) &&
            styles.buttonDisabled,
        ]}
        onPress={handleImport}
        disabled={working || !status.valid || picks.length === 0}
      >
        {working ? (
          <ActivityIndicator color={colors.white} />
        ) : (
          <Text style={styles.buttonText}>
            {t('addKey.mnemonicImport', {n: picks.length})}
          </Text>
        )}
      </TouchableOpacity>

      <QrScannerModal
        visible={scanning}
        onClose={() => setScanning(false)}
        onScanned={v => {
          setPhrase(v);
          keyChanged();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  label: {
    fontSize: fontSize.md,
    color: colors.text,
    marginBottom: spacing.sm,
    fontWeight: '600',
  },
  input: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: spacing.md,
    fontSize: fontSize.md,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.md,
    minHeight: 48,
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
  },
  scanButton: {
    marginLeft: spacing.sm,
    minHeight: 48,
    minWidth: 48,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  status: {
    fontSize: fontSize.sm,
    marginTop: -spacing.sm,
    marginBottom: spacing.md,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  chipText: {
    fontSize: fontSize.sm,
    color: colors.text,
  },
  chipTextActive: {
    color: colors.white,
    fontWeight: '600',
  },
  pathText: {
    fontFamily: 'monospace',
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    marginBottom: spacing.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: colors.border,
    marginRight: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  checkmark: {
    color: colors.white,
    fontSize: 14,
    fontWeight: 'bold',
  },
  address: {
    fontFamily: 'monospace',
    fontSize: fontSize.sm,
    color: colors.text,
  },
  rowPath: {
    fontFamily: 'monospace',
    fontSize: 11,
    color: colors.textSecondary,
  },
  pager: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.md,
    marginTop: spacing.md,
  },
  pagerButton: {
    color: colors.primary,
    fontSize: fontSize.md,
    fontWeight: '600',
  },
  disabled: {
    opacity: 0.35,
  },
  pageLabel: {
    fontSize: fontSize.sm,
    color: colors.text,
  },
  jumpInput: {
    minWidth: 80,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    color: colors.text,
    fontSize: fontSize.sm,
  },
  note: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    marginVertical: spacing.lg,
    lineHeight: 18,
  },
  button: {
    backgroundColor: colors.primary,
    borderRadius: 12,
    padding: spacing.md,
    alignItems: 'center',
    marginBottom: spacing.xxl,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: colors.white,
    fontSize: fontSize.lg,
    fontWeight: '600',
  },
});
