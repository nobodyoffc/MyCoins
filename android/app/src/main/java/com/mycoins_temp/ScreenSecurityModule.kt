package com.mycoins_temp

import android.app.Activity
import android.view.WindowManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil

/**
 * Turns FLAG_SECURE on and off so screenshots and screen recording are blocked
 * only while a screen that shows or takes a secret (prikey, password) is open.
 * JS reference-counts the callers; see src/utils/screen-security.ts.
 *
 * React Native's Modal copies FLAG_SECURE from the Activity only when the
 * dialog is created, so JS waits for setSecure(true) to resolve before it
 * shows a modal that holds a secret.
 */
class ScreenSecurityModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  @ReactMethod
  fun setSecure(secure: Boolean, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      Companion.secure = secure
      reactApplicationContext.currentActivity?.let { apply(it) }
      promise.resolve(null)
    }
  }

  companion object {
    const val NAME = "ScreenSecurity"

    /** Last state JS asked for, re-applied if the Activity is recreated. */
    @Volatile var secure: Boolean = false

    fun apply(activity: Activity) {
      if (secure) {
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      } else {
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    }
  }
}
