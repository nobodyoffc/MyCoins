package com.mycoins.argon2;

/**
 * Argon2id v1.3 in C. The JavaScript one (src/crypto/vendor/noble-argon2.js)
 * runs on Hermes without a JIT and takes far too long at the cost phrase keys
 * and Freer ciphers use (3 passes over 64 MiB); this gives the same bytes in
 * about a second. Same JNI wrapper as Freer's FC-AJDK NativeArgon2.
 */
public final class NativeArgon2 {
    private static final boolean AVAILABLE = load();

    private NativeArgon2() {
    }

    private static boolean load() {
        try {
            System.loadLibrary("mcargon2");
            return true;
        } catch (UnsatisfiedLinkError | SecurityException e) {
            return false;
        }
    }

    public static boolean isAvailable() {
        return AVAILABLE;
    }

    /** @return the raw hash, or null if the inputs are out of range or memory runs out. */
    public static native byte[] argon2id(byte[] password, byte[] salt, int iterations, int memoryKib,
                                         int parallelism, int outLen);
}
