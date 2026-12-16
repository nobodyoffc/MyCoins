import React, {useState} from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import {useAccountStore} from '../store/account-store';
import {KeyEntry} from '../account/keystore';
import {colors, spacing, fontSize} from '../utils/theme';
import {useT} from '../i18n';
import {useSecureScreen} from '../utils/screen-security';
import {QrScanIcon} from '../components/TabIcons';
import {QrScannerModal} from '../components/QrScannerModal';
import {SecretKdf, DEFAULT_SECRET_KDF} from '../crypto/kdf';
import {BackupKeyModal} from '../components/BackupKeyModal';
import {MnemonicImportPanel} from '../components/MnemonicImportPanel';
import {detectPrikeyFormat} from '../utils/prikey-format';

// 'prikey' takes a hex prikey, a WIF prikey or a key cipher JSON; which one is
// recognized from the text itself.
type ImportMode = 'random' | 'prikey' | 'secret' | 'mnemonic' | 'pubkey';

// Which field a scan result should be written into.
type ScanTarget = 'input' | 'cipherPassword';

export function AddKeyScreen({navigation}: any) {
  const t = useT();
  // A prikey is typed here in plain text.
  useSecureScreen({warnOnScreenshot: true});
  const [mode, setMode] = useState<ImportMode>('random');
  const [inputValue, setInputValue] = useState('');
  const [cipherPassword, setCipherPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [scanTarget, setScanTarget] = useState<ScanTarget | null>(null);
  const [secretKdf, setSecretKdf] = useState<SecretKdf>(DEFAULT_SECRET_KDF);
  // 0..1 while Argon2id runs; null when no derivation is in flight.
  const [kdfProgress, setKdfProgress] = useState<number | null>(null);
  // Set once a new key is added and the user chose to back it up right away.
  const [backupKeyId, setBackupKeyId] = useState<string | null>(null);

  const handleScanned = (value: string) => {
    if (scanTarget === 'cipherPassword') {
      setCipherPassword(value);
    } else if (scanTarget === 'input') {
      setInputValue(value);
    }
  };
  // Only meaningful in 'prikey' mode: what the pasted text looks like.
  const prikeyFormat = mode === 'prikey' ? detectPrikeyFormat(inputValue) : null;
  const {
    keys,
    addRandomKey,
    importKeyHex,
    importKeyWIF,
    importKeyFromSecret,
    importPublicKey,
    importKeyCipher,
    importPrivateKeys,
  } = useAccountStore();
  // Read from the store so the dialog sees the flag flip when it is marked backed up.
  const backupKey = keys.find(k => k.id === backupKeyId);

  // A fresh prikey lives only on this device, so nudge the user to save it now.
  // Backing up is optional — "Later" just returns to the key list.
  const promptBackup = (entry: KeyEntry) => {
    if (entry.isWatchOnly || !entry.privateKey) {
      Alert.alert(t('addKey.success'), t('addKey.keyAdded', {id: entry.id}), [
        {text: t('common.ok'), onPress: () => navigation.goBack()},
      ]);
      return;
    }
    Alert.alert(
      t('backup.promptTitle'),
      `${t('addKey.keyAdded', {id: entry.id})}\n\n${t('backup.promptMsg')}`,
      [
        {text: t('backup.later'), style: 'cancel', onPress: () => navigation.goBack()},
        {text: t('backup.backupNow'), onPress: () => setBackupKeyId(entry.id)},
      ],
    );
  };

  const handleAdd = async () => {
    setLoading(true);
    try {
      let entry;
      switch (mode) {
        case 'random':
          entry = await addRandomKey();
          break;
        case 'prikey':
          if (!inputValue.trim()) {
            Alert.alert(t('common.error'), t('addKey.errorEnterPrikey'));
            return;
          }
          if (prikeyFormat === 'hex') {
            entry = await importKeyHex(inputValue.trim());
          } else if (prikeyFormat === 'wif') {
            entry = await importKeyWIF(inputValue.trim());
          } else if (prikeyFormat === 'cipher') {
            if (!cipherPassword) {
              Alert.alert(t('common.error'), t('addKey.errorEnterCipherPassword'));
              return;
            }
            // A Freer cipher derives its key with Argon2id: seconds on a phone.
            entry = await importKeyCipher(inputValue.trim(), cipherPassword, setKdfProgress);
          } else {
            Alert.alert(t('common.error'), t('addKey.errorUnknownPrikey'));
            return;
          }
          break;
        case 'secret':
          entry = await importKeyFromSecret(
            inputValue.trim(),
            secretKdf,
            // Argon2id takes seconds on a phone; surface how far along it is.
            secretKdf === 'argon2id' ? setKdfProgress : undefined,
          );
          break;
        case 'pubkey':
          if (!inputValue.trim()) {
            Alert.alert(t('common.error'), t('addKey.errorEnterPubkey'));
            return;
          }
          entry = await importPublicKey(inputValue.trim());
          break;
      }
      promptBackup(entry!);
    } catch (err: any) {
      Alert.alert(t('common.error'), err.message);
    } finally {
      setLoading(false);
      setKdfProgress(null);
    }
  };

  // Secret mode derives the key with a chosen KDF. Argon2id is memory-hard and
  // the default; SHA256 is a single fast hash, so a guessable phrase is cheap to
  // brute-force — confirm before using it, the way Freer does.
  const handleAddPress = () => {
    if (mode !== 'secret') {
      handleAdd();
      return;
    }
    if (!inputValue.trim()) {
      Alert.alert(t('common.error'), t('addKey.errorEnterSecret'));
      return;
    }
    if (secretKdf === 'sha256') {
      Alert.alert(t('addKey.kdfSha256WarnTitle'), t('addKey.kdfSha256WarnMsg'), [
        {text: t('common.cancel'), style: 'cancel'},
        {text: t('addKey.kdfProceed'), style: 'destructive', onPress: handleAdd},
      ]);
      return;
    }
    handleAdd();
  };

  // Keys ported from a mnemonic: the phrase is their backup, so no backup prompt.
  const handleMnemonicImport = async (privKeys: Uint8Array[]) => {
    const {added, skipped} = await importPrivateKeys(privKeys);
    if (added.length === 0) {
      Alert.alert(t('common.error'), t('addKey.mnemonicAllHere'));
      return;
    }
    Alert.alert(t('addKey.success'), t('addKey.mnemonicDone', {added: added.length, skipped}), [
      {text: t('common.ok'), onPress: () => navigation.goBack()},
    ]);
  };

  const modes: {key: ImportMode; label: string; desc: string}[] = [
    {key: 'random', label: t('addKey.modeRandomLabel'), desc: t('addKey.modeRandomDesc')},
    {key: 'prikey', label: t('addKey.modeImportLabel'), desc: t('addKey.modeImportDesc')},
    {key: 'secret', label: t('addKey.modeSecretLabel'), desc: t('addKey.modeSecretDesc')},
    {key: 'mnemonic', label: t('addKey.modeMnemonicLabel'), desc: t('addKey.modeMnemonicDesc')},
    {key: 'pubkey', label: t('addKey.modePubkeyLabel'), desc: t('addKey.modePubkeyDesc')},
  ];

  return (
    <ScrollView style={styles.container}>
      <Text style={styles.title}>{t('addKey.title')}</Text>

      <Text style={styles.sectionTitle}>{t('addKey.source')}</Text>
      <View style={styles.modeContainer}>
        {modes.map(m => (
          <TouchableOpacity
            key={m.key}
            style={[styles.modeButton, mode === m.key && styles.modeButtonActive]}
            onPress={() => {
              setMode(m.key);
              setInputValue('');
              setCipherPassword('');
              setSecretKdf(DEFAULT_SECRET_KDF);
            }}>
            <Text
              style={[
                styles.modeButtonText,
                mode === m.key && styles.modeButtonTextActive,
              ]}>
              {m.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.modeDesc}>
        {modes.find(m => m.key === mode)?.desc}
      </Text>

      {mode === 'mnemonic' && <MnemonicImportPanel onImport={handleMnemonicImport} />}

      {mode !== 'random' && mode !== 'mnemonic' && (
        <>
          <Text style={styles.label}>
            {mode === 'prikey'
              ? t('addKey.labelPrikey')
              : mode === 'secret'
              ? t('addKey.labelSecretString')
              : t('addKey.labelPublicKeyHex')}
          </Text>
          <View style={styles.inputRow}>
            <TextInput
              style={[
                styles.input,
                styles.inputFlex,
                mode === 'secret' ? null : styles.monoInput,
              ]}
              value={inputValue}
              onChangeText={setInputValue}
              placeholder={
                mode === 'prikey'
                  ? t('addKey.placeholderPrikey')
                  : mode === 'secret'
                  ? t('addKey.placeholderSecret')
                  : t('addKey.placeholderPubkey')
              }
              placeholderTextColor={colors.textLight}
              multiline={mode !== 'secret'}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TouchableOpacity
              style={styles.scanButton}
              onPress={() => setScanTarget('input')}
              accessibilityLabel={t('scanner.title')}>
              <QrScanIcon size={24} color={colors.primary} />
            </TouchableOpacity>
          </View>
          {prikeyFormat && (
            <Text style={styles.detected}>
              {t('addKey.detectedFormat', {
                format: t(
                  prikeyFormat === 'hex'
                    ? 'addKey.formatHex'
                    : prikeyFormat === 'wif'
                    ? 'addKey.formatWif'
                    : 'addKey.formatCipher',
                ),
              })}
            </Text>
          )}
          {mode === 'secret' && (
            <>
              <Text style={styles.label}>{t('addKey.kdfLabel')}</Text>
              <View style={styles.kdfToggle}>
                {(['argon2id', 'sha256'] as SecretKdf[]).map(k => (
                  <TouchableOpacity
                    key={k}
                    style={[
                      styles.kdfButton,
                      secretKdf === k && styles.kdfButtonActive,
                    ]}
                    onPress={() => setSecretKdf(k)}>
                    <Text
                      style={[
                        styles.kdfButtonText,
                        secretKdf === k && styles.kdfButtonTextActive,
                      ]}>
                      {k === 'argon2id'
                        ? t('addKey.kdfArgon2id')
                        : t('addKey.kdfSha256')}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={styles.kdfDesc}>
                {secretKdf === 'argon2id'
                  ? t('addKey.kdfArgon2idDesc')
                  : t('addKey.kdfSha256Desc')}
              </Text>
            </>
          )}
          {prikeyFormat === 'cipher' && (
            <>
              <Text style={styles.label}>{t('addKey.labelPassword')}</Text>
              <View style={styles.inputRow}>
                <TextInput
                  style={[styles.input, styles.inputFlex]}
                  value={cipherPassword}
                  onChangeText={setCipherPassword}
                  placeholder={t('addKey.placeholderCipherPassword')}
                  placeholderTextColor={colors.textLight}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                />
                <TouchableOpacity
                  style={styles.scanButton}
                  onPress={() => setScanTarget('cipherPassword')}
                  accessibilityLabel={t('scanner.title')}>
                  <QrScanIcon size={24} color={colors.primary} />
                </TouchableOpacity>
              </View>
            </>
          )}
        </>
      )}

      {mode !== 'mnemonic' && (
        <TouchableOpacity
          style={[styles.button, loading && styles.buttonDisabled]}
          onPress={handleAddPress}
          disabled={loading}>
          {loading ? (
            <ActivityIndicator color={colors.white} />
          ) : (
            <Text style={styles.buttonText}>
              {mode === 'random' ? t('addKey.generateKey') : t('addKey.importKey')}
            </Text>
          )}
        </TouchableOpacity>
      )}

      {kdfProgress !== null && (
        <View style={styles.kdfProgressBox}>
          <View style={styles.kdfProgressTrack}>
            <View style={[styles.kdfProgressFill, {width: `${Math.round(kdfProgress * 100)}%`}]} />
          </View>
          <Text style={styles.kdfProgress}>
            {t('addKey.kdfDeriving', {percent: Math.round(kdfProgress * 100)})}
          </Text>
        </View>
      )}

      <QrScannerModal
        visible={scanTarget !== null}
        onClose={() => setScanTarget(null)}
        onScanned={handleScanned}
      />

      <BackupKeyModal
        visible={backupKey != null}
        keyEntry={backupKey}
        onClose={() => {
          setBackupKeyId(null);
          navigation.goBack();
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    padding: spacing.lg,
  },
  title: {
    fontSize: fontSize.xxl,
    fontWeight: 'bold',
    color: colors.text,
    marginBottom: spacing.lg,
  },
  sectionTitle: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: spacing.sm,
  },
  modeContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  modeButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modeButtonActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  modeButtonText: {
    fontSize: fontSize.md,
    color: colors.text,
  },
  modeButtonTextActive: {
    color: colors.white,
    fontWeight: '600',
  },
  modeDesc: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    marginBottom: spacing.lg,
  },
  label: {
    fontSize: fontSize.md,
    color: colors.text,
    marginBottom: spacing.sm,
    fontWeight: '600',
  },
  detected: {
    fontSize: fontSize.sm,
    color: colors.primary,
    marginTop: -spacing.md,
    marginBottom: spacing.lg,
  },
  kdfToggle: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  kdfButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  kdfButtonActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  kdfButtonText: {
    fontSize: fontSize.md,
    color: colors.text,
  },
  kdfButtonTextActive: {
    color: colors.white,
    fontWeight: '600',
  },
  kdfDesc: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    marginBottom: spacing.lg,
    lineHeight: 18,
  },
  kdfProgressBox: {
    marginTop: -spacing.md,
    marginBottom: spacing.xxl,
  },
  kdfProgressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.border,
    overflow: 'hidden',
  },
  kdfProgressFill: {
    height: '100%',
    backgroundColor: colors.primary,
  },
  kdfProgress: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
  input: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: spacing.md,
    fontSize: fontSize.md,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.lg,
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
