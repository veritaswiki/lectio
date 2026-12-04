package wiki.lectio.app

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.text.InputType
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File
import java.io.FileOutputStream

class MainActivity : AppCompatActivity() {
    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var offlineOverlay: LinearLayout
    private lateinit var offlineDetailView: TextView

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var lastBackPressMs: Long = 0L
    private var currentServerUrl: String = ServerConfig.DEFAULT_SERVER_URL

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = filePathCallback
            filePathCallback = null
            if (cb == null) return@registerForActivityResult
            val data = result.data
            if (result.resultCode != RESULT_OK || data == null) {
                cb.onReceiveValue(null)
                return@registerForActivityResult
            }
            val clip = data.clipData
            val uris = if (clip != null && clip.itemCount > 0) {
                Array(clip.itemCount) { idx -> clip.getItemAt(idx).uri }
            } else {
                data.data?.let { arrayOf(it) }
            }
            cb.onReceiveValue(uris)
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        currentServerUrl = loadSavedServerUrl()

        WindowCompat.setDecorFitsSystemWindows(window, true)
        applySystemBarTheme(isSystemNightMode())

        rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        webView = createWebView()
        offlineOverlay = createOfflineOverlay()
        rootContainer.addView(webView)
        rootContainer.addView(offlineOverlay)
        setContentView(rootContainer)

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (offlineOverlay.visibility == View.VISIBLE) {
                        finish()
                        return
                    }
                    if (webView.canGoBack()) {
                        webView.goBack()
                        return
                    }
                    val now = System.currentTimeMillis()
                    if (now - lastBackPressMs < 2000L) {
                        finish()
                    } else {
                        lastBackPressMs = now
                        Toast.makeText(this@MainActivity, R.string.exit_confirm, Toast.LENGTH_SHORT).show()
                    }
                }
            },
        )

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            loadServer(currentServerUrl)
        }

        handleSpecialIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleSpecialIntent(intent)
    }

    private fun handleSpecialIntent(intent: Intent?) {
        if (intent == null) return
        val isServerShortcut = intent.action == ServerConfig.ACTION_SERVER_SETTINGS
        val isDeepLink = intent.data?.scheme == "lectio" && intent.data?.host == "server"
        if (isServerShortcut || isDeepLink) {
            showServerSettingsDialog()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(): WebView = WebView(this).apply {
        layoutParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT,
        )
        setBackgroundColor(if (isSystemNightMode()) COLOR_DARK_BG else COLOR_LIGHT_BG)
        overScrollMode = View.OVER_SCROLL_NEVER

        val wv = this
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(wv, true)
        }

        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = false
            builtInZoomControls = false
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = "$userAgentString LectioAndroid/${BuildConfig.VERSION_NAME}"
        }

        addJavascriptInterface(LectioBridge(), "LectioAndroid")

        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                if (url.startsWith("lectio://server", ignoreCase = true)) {
                    showServerSettingsDialog()
                    return true
                }
                if (ServerConfig.isSameOrigin(url, currentServerUrl)) {
                    return false
                }
                if (ServerConfig.isSafeExternalUrl(url)) {
                    runCatching {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                    }
                }
                return true
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                CookieManager.getInstance().flush()
                view?.evaluateJavascript(BRIDGE_BOOTSTRAP_JS, null)
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?,
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    val desc = error?.description?.toString().orEmpty()
                    showOfflineOverlay(desc)
                }
            }
        }

        webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                val allowMultiple = fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                val pickIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple)
                }
                val chooser = Intent.createChooser(pickIntent, getString(R.string.app_name))
                return try {
                    fileChooserLauncher.launch(chooser)
                    true
                } catch (_: Throwable) {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }

        setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (url.startsWith("blob:", ignoreCase = true)) {
                val fallbackName = ServerConfig.sanitizeFileName(
                    URLUtil.guessFileName(url, contentDisposition, mimeType),
                    "lectio-export.bin",
                )
                val safeUrl = url.replace("'", "\\'")
                val safeName = fallbackName.replace("'", "\\'")
                val safeMime = (mimeType ?: "application/octet-stream").replace("'", "\\'")
                evaluateJavascript(
                    "window.__lectioFetchBlob && window.__lectioFetchBlob('$safeUrl','$safeName','$safeMime');",
                    null,
                )
                return@setDownloadListener
            }
            if (!url.startsWith("http://") && !url.startsWith("https://")) return@setDownloadListener
            val filename = ServerConfig.sanitizeFileName(
                URLUtil.guessFileName(url, contentDisposition, mimeType),
                "lectio-export.bin",
            )
            runCatching {
                val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                val req = DownloadManager.Request(Uri.parse(url)).apply {
                    setTitle(filename)
                    setMimeType(mimeType)
                    val cookie = CookieManager.getInstance().getCookie(url)
                    if (!cookie.isNullOrBlank()) addRequestHeader("Cookie", cookie)
                    if (!userAgent.isNullOrBlank()) addRequestHeader("User-Agent", userAgent)
                    setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "Lectio/$filename")
                }
                dm.enqueue(req)
                Toast.makeText(
                    this@MainActivity,
                    getString(R.string.download_started, filename),
                    Toast.LENGTH_SHORT,
                ).show()
            }.onFailure {
                Toast.makeText(this@MainActivity, R.string.download_failed, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun createOfflineOverlay(): LinearLayout {
        val dark = isSystemNightMode()
        val bgColor = if (dark) COLOR_DARK_BG else COLOR_LIGHT_BG
        val inkPrimary = if (dark) Color.parseColor("#EBF0F7") else Color.parseColor("#191816")
        val inkSecondary = if (dark) Color.parseColor("#95A6C0") else Color.parseColor("#57534C")
        val accentBg = if (dark) Color.parseColor("#188375") else Color.parseColor("#0E6F68")

        val titleView = TextView(this).apply {
            text = getString(R.string.offline_title)
            textSize = 20f
            setTextColor(inkPrimary)
            gravity = Gravity.CENTER
        }
        offlineDetailView = TextView(this).apply {
            text = currentServerUrl
            textSize = 14f
            setTextColor(inkSecondary)
            gravity = Gravity.CENTER
            setPadding(0, dp(10), 0, dp(24))
        }
        val retryBtn = Button(this).apply {
            text = getString(R.string.offline_retry)
            setTextColor(Color.WHITE)
            isAllCaps = false
            background = GradientDrawable().apply {
                setColor(accentBg)
                cornerRadius = dp(10).toFloat()
            }
            setPadding(dp(22), dp(10), dp(22), dp(10))
            setOnClickListener { loadServer(currentServerUrl) }
        }
        val switchBtn = Button(this).apply {
            text = getString(R.string.offline_switch_server)
            setTextColor(inkPrimary)
            isAllCaps = false
            background = GradientDrawable().apply {
                setColor(Color.TRANSPARENT)
                setStroke(dp(1), inkSecondary)
                cornerRadius = dp(10).toFloat()
            }
            setPadding(dp(20), dp(10), dp(20), dp(10))
            setOnClickListener { showServerSettingsDialog() }
        }
        val buttonRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            addView(retryBtn)
            addView(
                switchBtn,
                LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { marginStart = dp(12) },
            )
        }

        return LinearLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(32), dp(32), dp(32), dp(32))
            setBackgroundColor(bgColor)
            visibility = View.GONE
            addView(titleView)
            addView(offlineDetailView)
            addView(buttonRow)
        }
    }

    private fun showOfflineOverlay(detail: String) {
        offlineDetailView.text = if (detail.isBlank()) currentServerUrl else "$currentServerUrl\n$detail"
        offlineOverlay.visibility = View.VISIBLE
    }

    private fun loadServer(url: String) {
        currentServerUrl = url
        offlineOverlay.visibility = View.GONE
        webView.loadUrl(url)
    }

    private fun showServerSettingsDialog() {
        val input = EditText(this).apply {
            hint = getString(R.string.server_dialog_hint)
            setText(currentServerUrl)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
            setSelection(text.length)
        }
        val container = FrameLayout(this).apply {
            setPadding(dp(24), dp(12), dp(24), dp(4))
            addView(input)
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.server_dialog_title)
            .setView(container)
            .setPositiveButton(R.string.server_dialog_save) { _, _ ->
                val normalized = ServerConfig.normalizeServerUrl(input.text?.toString())
                if (normalized == null) {
                    Toast.makeText(this, R.string.server_invalid_url, Toast.LENGTH_SHORT).show()
                } else {
                    saveServerUrl(normalized)
                    loadServer(normalized)
                }
            }
            .setNeutralButton(R.string.server_dialog_reset) { _, _ ->
                saveServerUrl(ServerConfig.DEFAULT_SERVER_URL)
                loadServer(ServerConfig.DEFAULT_SERVER_URL)
            }
            .setNegativeButton(R.string.server_dialog_cancel, null)
            .show()
    }

    private fun applySystemBarTheme(isDark: Boolean) {
        val bgColor = if (isDark) COLOR_DARK_BG else COLOR_LIGHT_BG
        @Suppress("DEPRECATION")
        window.statusBarColor = bgColor
        @Suppress("DEPRECATION")
        window.navigationBarColor = bgColor
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !isDark
            isAppearanceLightNavigationBars = !isDark
        }
    }

    private fun isSystemNightMode(): Boolean =
        (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    private fun loadSavedServerUrl(): String {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return ServerConfig.normalizeServerUrl(prefs.getString(KEY_SERVER_URL, null))
            ?: ServerConfig.DEFAULT_SERVER_URL
    }

    private fun saveServerUrl(url: String) {
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SERVER_URL, url)
            .apply()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    inner class LectioBridge {
        @JavascriptInterface
        fun setTheme(theme: String?) {
            val dark = theme.equals("dark", ignoreCase = true)
            runOnUiThread {
                applySystemBarTheme(dark)
                webView.setBackgroundColor(if (dark) COLOR_DARK_BG else COLOR_LIGHT_BG)
            }
        }

        @JavascriptInterface
        fun openServerSettings() {
            runOnUiThread { showServerSettingsDialog() }
        }

        @JavascriptInterface
        fun saveBase64Download(base64Data: String, fileName: String?, mimeType: String?) {
            val safeName = ServerConfig.sanitizeFileName(fileName, "lectio-export.bin")
            val safeMime = mimeType?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
            val bytes = runCatching { Base64.decode(base64Data, Base64.DEFAULT) }.getOrNull()
            if (bytes == null || bytes.isEmpty()) {
                runOnUiThread {
                    Toast.makeText(this@MainActivity, R.string.download_failed, Toast.LENGTH_SHORT).show()
                }
                return
            }
            val saved = runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                        put(MediaStore.Downloads.MIME_TYPE, safeMime)
                        put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Lectio")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: error("MediaStore insert returned null")
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                        ?: error("OutputStream unavailable")
                    values.clear()
                    values.put(MediaStore.Downloads.IS_PENDING, 0)
                    contentResolver.update(uri, values, null, null)
                } else {
                    @Suppress("DEPRECATION")
                    val dir = File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                        "Lectio",
                    )
                    dir.mkdirs()
                    FileOutputStream(File(dir, safeName)).use { it.write(bytes) }
                }
                true
            }.getOrDefault(false)

            runOnUiThread {
                val msg = if (saved) {
                    getString(R.string.download_saved, safeName)
                } else {
                    getString(R.string.download_failed)
                }
                Toast.makeText(this@MainActivity, msg, Toast.LENGTH_SHORT).show()
            }
        }
    }

    companion object {
        private const val PREFS_NAME = "lectio_android_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private val COLOR_LIGHT_BG = Color.parseColor("#F8F6F1")
        private val COLOR_DARK_BG = Color.parseColor("#080E17")

        private val BRIDGE_BOOTSTRAP_JS = """
            (function() {
              if (window.__lectioAndroidBound) return;
              window.__lectioAndroidBound = true;
              function syncTheme() {
                try {
                  var t = document.documentElement.getAttribute('data-theme') || 'light';
                  if (window.LectioAndroid && window.LectioAndroid.setTheme) {
                    window.LectioAndroid.setTheme(t);
                  }
                } catch (_) {}
              }
              syncTheme();
              new MutationObserver(syncTheme).observe(document.documentElement, {
                attributes: true,
                attributeFilter: ['data-theme']
              });
              window.__lectioFetchBlob = function(blobUrl, fileName, mimeType) {
                fetch(blobUrl).then(function(r) { return r.blob(); }).then(function(blob) {
                  var reader = new FileReader();
                  reader.onloadend = function() {
                    var res = String(reader.result || '');
                    var comma = res.indexOf(',');
                    var b64 = comma >= 0 ? res.slice(comma + 1) : res;
                    if (window.LectioAndroid && window.LectioAndroid.saveBase64Download) {
                      window.LectioAndroid.saveBase64Download(b64, fileName, blob.type || mimeType);
                    }
                  };
                  reader.readAsDataURL(blob);
                }).catch(function() {});
              };
            })();
        """.trimIndent()
    }
}
