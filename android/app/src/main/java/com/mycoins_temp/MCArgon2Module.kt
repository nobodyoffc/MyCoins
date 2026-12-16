package com.mycoins_temp

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.mycoins.argon2.NativeArgon2
import java.util.concurrent.Executors

/**
 * Argon2id for src/crypto/kdf.ts, run in C. The same module and method as the
 * iOS app's MCArgon2.m: hex in, hex out.
 */
class MCArgon2Module(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  override fun getConstants(): Map<String, Any> = mapOf("available" to NativeArgon2.isAvailable())

  @ReactMethod
  fun argon2id(
      passwordHex: String,
      saltHex: String,
      iterations: Double,
      memoryKiB: Double,
      parallelism: Double,
      length: Double,
      promise: Promise,
  ) {
    // Off the JavaScript thread, so the screen keeps moving.
    worker.execute {
      val password = fromHex(passwordHex)
      val salt = fromHex(saltHex)
      if (password == null || salt == null || length < 4 || length > 1024) {
        promise.reject("argon2_input", "Bad Argon2 input")
        return@execute
      }
      val out =
          try {
            NativeArgon2.argon2id(
                password, salt, iterations.toInt(), memoryKiB.toInt(), parallelism.toInt(), length.toInt())
          } catch (e: UnsatisfiedLinkError) {
            null
          } finally {
            password.fill(0)
          }
      if (out == null) {
        promise.reject("argon2_failed", "Argon2 failed")
        return@execute
      }
      val hex = out.joinToString("") { "%02x".format(it) }
      // The derived key is a private key: do not leave a copy behind.
      out.fill(0)
      promise.resolve(hex)
    }
  }

  companion object {
    const val NAME = "MCArgon2"
    private val worker = Executors.newSingleThreadExecutor()

    private fun fromHex(hex: String): ByteArray? {
      if (hex.length % 2 != 0) return null
      return try {
        ByteArray(hex.length / 2) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
      } catch (e: NumberFormatException) {
        null
      }
    }
  }
}
