package it.qursor.locus.mobile

import android.app.Activity
import android.content.pm.PackageManager
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.security.keystore.UserNotAuthenticatedException
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

@InvokeArg
class UnlockArgs {
  var reason: String = "Unlock Locus"
}

@InvokeArg
class SignArgs {
  lateinit var key: String
  lateinit var message: String
  var reason: String = "Confirm with your fingerprint"
}

/**
 * The phone's two keys in the Android Keystore, each behind a strong
 * biometric (ADR-0141 §2, ADR-0149). The connection key opens for an hour
 * after a check; the per-use key asks at every signature. Rust calls this;
 * the WebView cannot.
 */
@TauriPlugin
class KeystorePlugin(private val activity: Activity) : Plugin(activity) {
  private val store: KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  /** The check when Locus opens; creates missing keys; returns both public keys. */
  @Command
  fun unlock(invoke: Invoke) {
    val args = invoke.parseArgs(UnlockArgs::class.java)
    if (!canAsk(invoke)) return
    prompt(invoke, args.reason, null) {
      try {
        var created = false
        for ((alias, seconds) in listOf(CONN to 3600, USE to 0)) {
          if (!store.containsAlias(alias)) {
            generate(alias, seconds)
            created = true
          }
        }
        invoke.resolve(
          JSObject()
            .put("conn", publicKey(CONN))
            .put("perUse", publicKey(USE))
            .put("created", created),
        )
      } catch (e: Exception) {
        invoke.reject(e.message ?: "Keystore failed", "failed")
      }
    }
  }

  /** A raw SHA256withECDSA signature, DER, base64. */
  @Command
  fun sign(invoke: Invoke) {
    val args = invoke.parseArgs(SignArgs::class.java)
    val alias = if (args.key == "use") USE else CONN
    val message = Base64.decode(args.message, Base64.NO_WRAP)
    val signature: Signature
    try {
      val key = store.getKey(alias, null) as? PrivateKey
        ?: return invoke.reject("No key: unlock Locus again", "invalidated")
      signature = Signature.getInstance("SHA256withECDSA").apply { initSign(key) }
    } catch (e: KeyPermanentlyInvalidatedException) {
      return invalidated(invoke)
    } catch (e: UserNotAuthenticatedException) {
      return invoke.reject("Locked", "locked")
    } catch (e: Exception) {
      return invoke.reject(e.message ?: "Keystore failed", "failed")
    }
    if (alias == CONN) return finish(invoke, signature, message)
    if (!canAsk(invoke)) return
    prompt(invoke, args.reason, signature) { finish(invoke, it ?: signature, message) }
  }

  private fun finish(invoke: Invoke, signature: Signature, message: ByteArray) {
    try {
      signature.update(message)
      val der = signature.sign()
      invoke.resolve(JSObject().put("sig", Base64.encodeToString(der, Base64.NO_WRAP)))
    } catch (e: UserNotAuthenticatedException) {
      invoke.reject("Locked", "locked")
    } catch (e: KeyPermanentlyInvalidatedException) {
      invalidated(invoke)
    } catch (e: Exception) {
      invoke.reject(e.message ?: "Signing failed", "failed")
    }
  }

  /** A new fingerprint or face made the keys unusable: both go, every host pairs again. */
  private fun invalidated(invoke: Invoke) {
    for (alias in listOf(CONN, USE)) runCatching { store.deleteEntry(alias) }
    invoke.reject("Biometrics changed", "invalidated")
  }

  private fun canAsk(invoke: Invoke): Boolean {
    val manager = activity.getSystemService(BiometricManager::class.java)
    if (manager?.canAuthenticate(BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS) return true
    invoke.reject("No strong biometric enrolled", "noBiometric")
    return false
  }

  /** Shows the system prompt; `done` gets the unlocked signature, if one was given. */
  private fun prompt(
    invoke: Invoke,
    reason: String,
    signature: Signature?,
    done: (Signature?) -> Unit,
  ) {
    activity.runOnUiThread {
      val executor = activity.mainExecutor
      val dialog = BiometricPrompt.Builder(activity)
        .setTitle("Locus Mobile")
        .setSubtitle(reason)
        .setAllowedAuthenticators(BIOMETRIC_STRONG)
        // The framework reports Cancel here only, never to the callback.
        .setNegativeButton("Cancel", executor) { _, _ -> invoke.reject("Cancelled", "cancelled") }
        .build()
      val callback = object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          done(result.cryptoObject?.signature)
        }

        override fun onAuthenticationError(code: Int, message: CharSequence) {
          val kind = when (code) {
            BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED,
            BiometricPrompt.BIOMETRIC_ERROR_CANCELED -> "cancelled"
            BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT,
            BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT -> "lockout"
            BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS,
            BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT,
            BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE -> "noBiometric"
            else -> "failed"
          }
          invoke.reject(message.toString(), kind)
        }
      }
      val cancel = CancellationSignal()
      if (signature == null) {
        dialog.authenticate(cancel, executor, callback)
      } else {
        dialog.authenticate(BiometricPrompt.CryptoObject(signature), cancel, executor, callback)
      }
    }
  }

  private fun publicKey(alias: String): String =
    Base64.encodeToString(store.getCertificate(alias).publicKey.encoded, Base64.NO_WRAP)

  /** P-256, SHA-256, strong biometric only; StrongBox when the phone has one. */
  private fun generate(alias: String, seconds: Int) {
    fun spec(strongBox: Boolean) = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      .setUserAuthenticationRequired(true)
      .setUserAuthenticationParameters(seconds, KeyProperties.AUTH_BIOMETRIC_STRONG)
      .setInvalidatedByBiometricEnrollment(true)
      .setIsStrongBoxBacked(strongBox)
      .build()
    val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
    val strongBox = activity.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    try {
      generator.initialize(spec(strongBox))
      generator.generateKeyPair()
    } catch (e: StrongBoxUnavailableException) {
      generator.initialize(spec(false))
      generator.generateKeyPair()
    }
  }

  companion object {
    const val CONN = "locus-conn-1"
    const val USE = "locus-use-1"
  }
}
