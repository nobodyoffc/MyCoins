package com.mycoins_temp

import android.os.Build
import android.os.Bundle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "mycoins_temp"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onCreate(savedInstanceState: Bundle?) {
    // Pass null instead of savedInstanceState. When Android kills the
    // backgrounded process after a long sleep and later recreates the Activity,
    // the saved state holds a stale native fragment hierarchy that
    // react-native-screens cannot restore, which crashes on resume. Passing
    // null discards that state so React Navigation rebuilds the screens from JS.
    // See: https://github.com/software-mansion/react-native-screens#android
    super.onCreate(null)
    // Screenshots are allowed except on screens that show or take a secret;
    // those turn FLAG_SECURE on through ScreenSecurityModule. Re-apply its
    // state in case this Activity was recreated while such a screen was open.
    ScreenSecurityModule.apply(this)
    // Keep balances and addresses out of the recent-apps thumbnail, which
    // FLAG_SECURE used to blank. Only available from Android 13.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      setRecentsScreenshotEnabled(false)
    }
  }
}
