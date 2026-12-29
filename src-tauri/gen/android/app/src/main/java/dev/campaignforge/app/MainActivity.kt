package dev.campaignforge.app

import android.Manifest
import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

class MainActivity : TauriActivity() {
  /**
   * Finding a GM's table uses mDNS, which is multicast. Android drops
   * multicast packets unless an app holds a multicast lock, so hold one
   * while the app is on screen: that is when the player is looking for a
   * table.
   */
  private var multicastLock: WifiManager.MulticastLock? = null

  private var page: WebView? = null

  // Only the installed app's top-level window can request display mode.
  // WebView video fullscreen cannot put an HTML scene into immersive mode.
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    page = webView
    // Tell the page it is on a TV before it first paints: the ten-foot
    // layout and D-pad navigation key off this marker (src/lib/platform.ts).
    // The first page load comes after this call, so nothing reloads.
    if (isTelevision()) webView.settings.userAgentString += " CampaignForgeTV"
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return

    var receiver: JavaScriptReplyProxy? = null
    val back = object : OnBackPressedCallback(false) {
      override fun handleOnBackPressed() {
        receiver?.postMessage("back")
      }
    }
    onBackPressedDispatcher.addCallback(this, back)
    // A TV display and a seated player each ask for the screen to stay on.
    // Neither may switch the other's off. Android drops it by itself while
    // another app is in front.
    //
    // Asked of the window, not of the WebView: Chromium uses the view's own
    // `keepScreenOn` for its screen locks, and clears it when one ends.
    var display = false
    var seated = false
    fun keepScreenOn() {
      val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
      if (display || seated) window.addFlags(flag) else window.clearFlags(flag)
    }
    val origins = setOf("http://tauri.localhost", "https://tauri.localhost")
    WebViewCompat.addWebMessageListener(webView, "campaignForgeDisplay", origins) {
      _, message, _, mainFrame, reply ->
      if (!mainFrame) return@addWebMessageListener
      val mode = message.data
      val immersive = when (mode) {
        "pairing", "display" -> true
        "lobby", "exit" -> false
        else -> return@addWebMessageListener
      }
      receiver = if (mode == "exit") null else reply
      back.isEnabled = receiver != null
      display = mode == "display"
      keepScreenOn()
      val bars = WindowInsetsCompat.Type.systemBars()
      val controller = WindowCompat.getInsetsController(window, webView)
      if (immersive) {
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(bars)
      } else {
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
        controller.show(bars)
      }
    }
    WebViewCompat.addWebMessageListener(webView, "campaignForgeAwake", origins) {
      _, message, _, mainFrame, _ ->
      if (!mainFrame) return@addWebMessageListener
      seated = when (message.data) {
        "on" -> true
        "off" -> false
        else -> return@addWebMessageListener
      }
      keepScreenOn()
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Light status bar icons over the page: the app's default themes are
    // dark, whatever the system's own light/dark setting says. The
    // navigation bar keeps the system's style, which draws the three-button
    // bar below the page and the gesture pill over it.
    enableEdgeToEdge(statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT))
    super.onCreate(savedInstanceState)
    makeRoomForKeyboard()

    // Both players and screens discover nearby tables from the welcome page.
    if (Build.VERSION.SDK_INT >= 37 && savedInstanceState == null &&
        checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(arrayOf(Manifest.permission.ACCESS_LOCAL_NETWORK)) { granted ->
        if (granted != true) {
          Toast.makeText(this, R.string.table_network_permission, Toast.LENGTH_LONG).show()
        }
      }
    }
  }

  /**
   * The keyboard makes the page shorter. An edge-to-edge window keeps its
   * size, and the page would slide up under the status bar instead. The page
   * is told what is left of the insets, so it does not make room twice, and
   * `data-keyboard` on <html> lets it leave that room to what is typed.
   */
  private fun makeRoomForKeyboard() {
    val content = findViewById<View>(android.R.id.content)
    // Seen below the page while the keyboard slides in: the default theme's
    // background rather than a flash of white.
    content.setBackgroundColor(Color.rgb(0x0e, 0x0f, 0x13))
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      view.setPadding(0, 0, 0, keyboard)
      page?.evaluateJavascript(
        "document.documentElement.toggleAttribute('data-keyboard', ${keyboard > 0})", null)
      insets.inset(0, 0, 0, keyboard)
    }
  }

  /** Android TV and Google TV: the television UI mode, or a leanback launcher. */
  private fun isTelevision(): Boolean {
    val uiMode = getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
    return uiMode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
      packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
  }

  override fun onStart() {
    super.onStart()
    val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    multicastLock = wifi?.createMulticastLock("campaign-forge-mdns")?.apply {
      setReferenceCounted(false)
      acquire()
    }
  }

  override fun onStop() {
    multicastLock?.takeIf { it.isHeld }?.release()
    multicastLock = null
    super.onStop()
  }
}
