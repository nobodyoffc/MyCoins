package com.mycoins_temp

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class ScreenSecurityPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
      when (name) {
        ScreenSecurityModule.NAME -> ScreenSecurityModule(reactContext)
        MCArgon2Module.NAME -> MCArgon2Module(reactContext)
        else -> null
      }

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    mapOf(
        ScreenSecurityModule.NAME to
            ReactModuleInfo(
                ScreenSecurityModule.NAME,
                ScreenSecurityModule::class.java.name,
                canOverrideExistingModule = false,
                needsEagerInit = false,
                isCxxModule = false,
                isTurboModule = false,
            ),
        MCArgon2Module.NAME to
            ReactModuleInfo(
                MCArgon2Module.NAME,
                MCArgon2Module::class.java.name,
                canOverrideExistingModule = false,
                needsEagerInit = false,
                isCxxModule = false,
                isTurboModule = false,
            ))
  }
}
