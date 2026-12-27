package app.chungushub.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Intent
import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.LayerDrawable
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.HttpAuthHandler
import android.webkit.SslErrorHandler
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
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.content.IntentCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class MainActivity : AppCompatActivity() {
    private lateinit var root: View
    private lateinit var setup: View
    private lateinit var addressInput: EditText
    private lateinit var status: TextView
    private lateinit var resume: Button
    private lateinit var progress: ProgressBar
    private lateinit var exports: DocumentExports
    private lateinit var shares: NativeShares
    private lateinit var chatShortcuts: ChatShortcuts
    private var incomingToken: String? = null
    private val sharedText = ClipboardTransfer { }
    private var browser: WebView? = null
    private var server: ServerAddress? = null
    private var pageBarColor = DEFAULT_BAR_COLOR
    private var pageBottomColor = DEFAULT_BAR_COLOR
    private var appliedBarColors: Pair<Int, Int>? = null
    private var bottomInset = 0
    private var chooserCallback: ValueCallback<Array<Uri>>? = null
    private var imeVisible = false
    private var keyboardMoving = false
    private var keyboardHeight = 0
    private var backPending = false
    private var startingLocal = false
    private var activityResumed = false
    private val speechWarmOwner = Any()
    private var stopReadingObserver: (() -> Unit)? = null
    private val speechSettings by lazy { SpeechSettings(applicationContext) }
    private val clipboard = ClipboardTransfer { text ->
        check(activityResumed && hasWindowFocus()) { "Return to Chungus and try copying again." }
        val manager = getSystemService(ClipboardManager::class.java)
        manager.setPrimaryClip(ClipData.newPlainText("Chungus", text))
        check(manager.primaryClip?.getItemAt(0)?.text?.toString() == text) { "Android did not retain the copied text." }
    }
    private val preferences by lazy { getSharedPreferences("server", MODE_PRIVATE) }

    private val chooseFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val callback = chooserCallback
        chooserCallback = null
        // Several picked files arrive as clip data, which parseResult never reads.
        val clip = result.data?.clipData?.takeIf { result.resultCode == RESULT_OK }
        val picked = clip?.let { (0 until it.itemCount).mapNotNull { index -> it.getItemAt(index).uri }.toTypedArray() }
        callback?.onReceiveValue(picked?.takeIf { it.isNotEmpty() }
            ?: WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
    }
    private val saveFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val uri = if (result.resultCode == RESULT_OK) result.data?.data else null
        exports.destination(uri)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(R.layout.activity_main)
        root = findViewById(R.id.root)
        setup = findViewById(R.id.setup)
        addressInput = findViewById(R.id.server_url)
        status = findViewById(R.id.setup_message)
        resume = findViewById(R.id.resume)
        progress = findViewById(R.id.progress)
        applySystemBarColor(DEFAULT_BAR_COLOR, DEFAULT_BAR_COLOR)
        WindowCompat.getInsetsController(window, root).show(WindowInsetsCompat.Type.systemBars())
        // The native root owns system-bar/cutout/IME padding. Consume the insets so
        // WebView does not apply them again through its viewport and CSS safe areas.
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
            keyboardHeight = keyboard.bottom
            // While the keyboard slides these insets already describe where it will end
            // up; the animation below says when the page takes that size.
            if (!keyboardMoving) notifyKeyboard()
            val bottom = if (keyboardMoving) view.paddingBottom else maxOf(bars.bottom, keyboard.bottom)
            view.setPadding(bars.left, bars.top, bars.right, bottom)
            if (bottomInset != bars.bottom) {
                bottomInset = bars.bottom
                appliedBarColors = null
                updateSystemBarColor()
            }
            WindowInsetsCompat.CONSUMED
        }
        // The page is resized once per keyboard movement and slides over that with a
        // transform of its own (keyboard-slide.ts). Resizing it every frame stuttered.
        ViewCompat.setWindowInsetsAnimationCallback(root, object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
            override fun onPrepare(animation: WindowInsetsAnimationCompat) {
                if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) keyboardMoving = true
            }
            override fun onStart(animation: WindowInsetsAnimationCompat, bounds: WindowInsetsAnimationCompat.BoundsCompat): WindowInsetsAnimationCompat.BoundsCompat {
                if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) slideKeyboard(animation.durationMillis)
                return bounds
            }
            override fun onProgress(insets: WindowInsetsCompat, running: MutableList<WindowInsetsAnimationCompat>) = insets
            override fun onEnd(animation: WindowInsetsAnimationCompat) {
                if (animation.typeMask and WindowInsetsCompat.Type.ime() == 0) return
                keyboardMoving = false
                settleKeyboard()
                notifyKeyboard()
            }
        })
        exports = DocumentExports(contentResolver, { runOnUiThread(it) }, { name, mime ->
            saveFile.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE); type = mime; putExtra(Intent.EXTRA_TITLE, name)
            })
        }, { toast("File saved.") })
        shares = NativeShares(applicationContext, { runOnUiThread(it) }, { shareIntent ->
            check(activityResumed && hasWindowFocus() && server?.trusts(browser?.url.orEmpty()) == true)
            startActivity(shareIntent)
        }, { notifyIncoming() }, { toast(it) })
        chatShortcuts = ChatShortcuts(this)
        stopReadingObserver = ReadAloudService.observe { notifyReading() }
        captureIncoming(intent, savedInstanceState?.getString("incomingShareToken"))
        addressInput.setText(preferences.getString("url", ""))
        restoreChatShortcut(intent, savedInstanceState)
        findViewById<Button>(R.id.connect).setOnClickListener { connect() }
        resume.setOnClickListener { closeSetup(); hideKeyboard() }
        addressInput.setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_GO) { connect(); true } else false
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { goBack() }
        })
        if (LocalServerService.available(this)) {
            findViewById<View>(R.id.local_choice).visibility = View.VISIBLE
            findViewById<Button>(R.id.run_local).setOnClickListener { startLocal() }
        }
        if (intent.action != SETTINGS_ACTION) resumeChoice()
    }

    private fun settleKeyboard() {
        val insets = ViewCompat.getRootWindowInsets(root) ?: return
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
        root.setPadding(root.paddingLeft, root.paddingTop, root.paddingRight, maxOf(bars.bottom, keyboard.bottom))
    }

    /** A growing page is resized now; a shrinking one once the keyboard has covered what it loses. */
    private fun slideKeyboard(duration: Long) {
        val view = browser ?: return settleKeyboard()
        if (server?.trusts(view.url.orEmpty()) != true) return settleKeyboard()
        val change = maxOf(bottomInset, keyboardHeight) - root.paddingBottom
        val cssChange = change / resources.displayMetrics.density
        view.evaluateJavascript("window.ChungusAndroidClient?.slideKeyboard?.($imeVisible, $cssChange, $duration)") {
            if (change < 0) settleKeyboard()
        }
    }

    /** Open what was chosen last time. Nothing chosen yet leaves the setup screen up. */
    private fun resumeChoice() {
        if (usesLocal()) startLocal()
        else if (!preferences.getString("url", "").isNullOrBlank()) connect()
    }

    // No saved mode means an install from before there was a choice: it has an address or nothing.
    private fun usesLocal() = preferences.getString("mode", null) == "local" && LocalServerService.available(this)

    private fun configuredUrl() = if (usesLocal()) LocalServerService.URL else preferences.getString("url", "").orEmpty()

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        captureIncoming(intent)
        if (intent.action == SETTINGS_ACTION) showSetup()
        if (intent.action == ChatShortcuts.OPEN_CHAT) {
            restoreChatShortcut(intent, null)
            if (chatShortcuts.pending != null) {
                if (browser == null) resumeChoice()
                else { closeSetup(); notifyChatShortcut() }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        incomingToken?.let { outState.putString("incomingShareToken", it) }
        chatShortcuts.save(outState)
        super.onSaveInstanceState(outState)
    }

    private fun captureIncoming(intent: Intent, restoredToken: String? = null) {
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return
        incomingToken = restoredToken ?: java.util.UUID.randomUUID().toString()
        val uris = mutableListOf<Uri>()
        if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
            uris.addAll(IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty())
        } else IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let { uris.add(it) }
        intent.clipData?.let { clip -> for (index in 0 until minOf(clip.itemCount, 20)) clip.getItemAt(index).uri?.let { uris.add(it) } }
        if (uris.isEmpty()) toast("No character file was shared.")
        else shares.capture(uris.distinct(), incomingToken!!)
    }

    private fun notifyIncoming() {
        val view = browser ?: return
        if (server?.trusts(view.url.orEmpty()) == true) view.evaluateJavascript("window.ChungusAndroidClient?.notifyIncoming?.()", null)
    }

    private fun restoreChatShortcut(intent: Intent, state: Bundle?) {
        if (intent.action != ChatShortcuts.OPEN_CHAT && state?.getBoolean("chatShortcutState") != true) return
        chatShortcuts.clearPending()
        runCatching {
            val configured = ServerAddress.parse(configuredUrl())
            if (state?.getBoolean("chatShortcutState") == true) chatShortcuts.restore(state, configured)
            else chatShortcuts.capture(intent, configured)
        }.onFailure { toast(it.message ?: "Could not open the chat shortcut.") }
    }

    private fun notifyChatShortcut() {
        val view = browser ?: return
        if (activityResumed && chatShortcuts.pending != null && server?.trusts(view.url.orEmpty()) == true)
            view.evaluateJavascript("window.ChungusAndroidClient?.notifyChatShortcut?.()", null)
    }

    private fun notifyReading() {
        val view = browser ?: return
        if (activityResumed && server?.trusts(view.url.orEmpty()) == true)
            view.evaluateJavascript("window.ChungusAndroidClient?.notifyReading?.()", null)
    }

    private fun connect() {
        val selected = try { ServerAddress.parse(addressInput.text.toString()).also { require(it.origin.startsWith("https://")) } }
        catch (_: Exception) { addressInput.error = "Enter a valid HTTPS address without credentials or query parameters."; return }
        if (!open(selected)) return
        preferences.edit().putString("mode", "remote").putString("url", selected.url).apply()
        addressInput.setText(selected.url)
        startingLocal = false
        LocalServerService.stop(this)
    }

    private fun startLocal() {
        if (startingLocal) return
        startingLocal = true
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        status.text = "Starting Chungus on this phone…"
        LocalServerService.start(this) { error ->
            startingLocal = false
            if (isDestroyed) return@start
            if (error != null) { showSetup(error); return@start }
            CookieManager.getInstance().setCookie(LocalServerService.URL, LocalServerService.cookie())
            // Keep the open page when the server was already running.
            // Remembered only once it works, so a failure does not become the next launch.
            preferences.edit().putString("mode", "local").apply()
            val local = ServerAddress.parse(LocalServerService.URL)
            // Keep the open page when it is already this server's.
            if (browser == null || server?.origin != local.origin) open(local)
            else closeSetup()
        }
    }

    private fun open(selected: ServerAddress): Boolean {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            status.setText(R.string.update_webview)
            return false
        }
        hideKeyboard()
        ReadAloudService.serverChanged(selected.origin)
        clipboard.cancel()
        sharedText.cancel()
        shares.cancel()
        exports.cancel()
        chooserCallback?.onReceiveValue(null); chooserCallback = null
        browser?.let { (it.parent as FrameLayout).removeView(it); it.destroy() }
        pageBarColor = DEFAULT_BAR_COLOR
        pageBottomColor = DEFAULT_BAR_COLOR
        server = selected
        chatShortcuts.serverChanged(selected)
        val view = createBrowser(selected)
        browser = view
        findViewById<FrameLayout>(R.id.web_container).addView(view,
            FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        setup.visibility = View.GONE
        status.text = ""
        refreshPage()
        view.loadUrl(selected.url)
        return true
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createBrowser(selected: ServerAddress): WebView {
        val view = object : WebView(this) {
            override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
                val connection = super.onCreateInputConnection(outAttrs)
                outAttrs.imeOptions = outAttrs.imeOptions or EditorInfo.IME_FLAG_NO_EXTRACT_UI
                return connection
            }
        }
        view.setBackgroundColor(DEFAULT_BAR_COLOR)
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = true
            displayZoomControls = false
            allowFileAccess = false
            allowContentAccess = true // Files selected by the user arrive as content:// URIs.
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(true)
            mediaPlaybackRequiresUserGesture = true
            userAgentString += " ChungusAndroid/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().apply { setAcceptCookie(true); setAcceptThirdPartyCookies(view, false) }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) WebViewCompat.addWebMessageListener(view, "ChungusNative", setOf(selected.origin)) { _, message, origin, mainFrame, reply ->
            if (!mainFrame || !selected.trusts(origin.toString()) || browser !== view || !selected.trusts(view.url.orEmpty())) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            if (data.length > 100000) return@addWebMessageListener
            runCatching {
                val payload = JSONObject(data)
                receive(payload, reply)
            }
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(view, assets.open("client.js").bufferedReader().use { it.readText() }, setOf(selected.origin))
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                if (selected.trusts(request.url.toString())) return false
                if (request.hasGesture()) openExternal(request.url)
                return true
            }
            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                clipboard.cancel()
                sharedText.cancel()
                shares.cancel()
                exports.cancel()
                progress.visibility = View.VISIBLE
            }
            override fun onPageFinished(view: WebView, url: String) {
                progress.visibility = View.GONE
                CookieManager.getInstance().flush()
                updatePageLifecycle(view)
                notifyIncoming()
                notifyChatShortcut()
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) showSetup("Could not connect. Check the address, your connection, and whether the server is running.")
            }
            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel()
                showSetup("The HTTPS certificate could not be verified. Check the server domain and certificate.")
            }
            override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String, realm: String) {
                if (!selected.trusts(view.url.orEmpty()) || !Uri.parse(selected.origin).host.equals(host, true)) { handler.cancel(); return }
                val fields = LinearLayout(this@MainActivity).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 8, 32, 8) }
                val username = EditText(this@MainActivity).apply { hint = "Username"; isSingleLine = true }
                val password = EditText(this@MainActivity).apply { hint = "Password"; isSingleLine = true; inputType = 129 }
                fields.addView(username); fields.addView(password)
                AlertDialog.Builder(this@MainActivity).setTitle("Server sign-in").setMessage(selected.origin).setView(fields)
                    .setPositiveButton("Sign in") { _, _ -> handler.proceed(username.text.toString(), password.text.toString()) }
                    .setNegativeButton("Cancel") { _, _ -> handler.cancel() }.setOnCancelListener { handler.cancel() }.show()
            }
            override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                clipboard.cancel()
                sharedText.cancel()
                shares.cancel()
                exports.cancel()
                (view.parent as? FrameLayout)?.removeView(view)
                if (browser === view) browser = null
                view.destroy()
                showSetup("Android released the page from memory. Tap Connect to reopen your server.")
                return true
            }
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) { progress.progress = newProgress }
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (!selected.trusts(view.url.orEmpty())) return false
                chooserCallback?.onReceiveValue(null)
                chooserCallback = callback
                val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }.map { type ->
                    if (type.startsWith('.')) android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.drop(1)) ?: "application/octet-stream" else type
                }.distinct()
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = types.singleOrNull() ?: "*/*"
                    if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                return try { chooseFile.launch(intent); true }
                catch (_: Exception) { chooserCallback = null; callback.onReceiveValue(null); true }
            }
            override fun onCreateWindow(view: WebView, dialog: Boolean, userGesture: Boolean, resultMsg: android.os.Message): Boolean {
                if (userGesture) view.hitTestResult.extra?.let { openExternal(Uri.parse(it)) }
                return false
            }
        }
        view.setDownloadListener { url, _, disposition, mime, _ ->
            if (selected.trusts(view.url.orEmpty())) {
                val filename = safeFilename(android.webkit.URLUtil.guessFileName(url, disposition, mime))
                view.evaluateJavascript("window.ChungusAndroidClient?.download(${JSONObject.quote(url)}, ${JSONObject.quote(filename)})", null)
            }
        }
        return view
    }

    private fun receive(message: JSONObject, proxy: JavaScriptReplyProxy) {
        val id = message.optString("id")
        val sharingReply: (JSONObject) -> Unit = { result ->
            result.put("id", id).put("ok", !result.has("error"))
            runCatching { proxy.postMessage(result.toString()) }
        }
        val reply: (Boolean, String, String?) -> Unit = { ok, error, transfer ->
            val result = JSONObject().put("id", id).put("ok", ok)
            if (error.isNotEmpty()) result.put("error", error)
            if (transfer != null) result.put("transfer", transfer)
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) runCatching { proxy.postMessage(result.toString()) }
        }
        when (val type = message.optString("type")) {
            "systemBars.theme" -> {
                val color = message.opt("color")
                pageBarColor = when {
                    color == JSONObject.NULL -> DEFAULT_BAR_COLOR
                    color is String && BAR_COLOR_PATTERN.matches(color) -> Color.parseColor(color)
                    else -> { reply(false, "Invalid theme color.", null); return }
                }
                // Absent from a page older than this app: both bars then take the one color.
                val bottom = message.optString("bottom")
                pageBottomColor = if (BAR_COLOR_PATTERN.matches(bottom)) Color.parseColor(bottom) else pageBarColor
                updateSystemBarColor()
                reply(true, "", null)
            }
            "speech.rules", "speech.rules.save" -> {
                try {
                    if (type == "speech.rules.save") SpeechRules.save(this, message.getJSONArray("rules"))
                    sharingReply(JSONObject().put("rules", SpeechRules.load(this)))
                } catch (error: Exception) { reply(false, error.message ?: "Could not update speech rules.", null) }
            }
            "speech.settings", "speech.settings.save" -> {
                try {
                    if (type == "speech.settings") {
                        check(activityResumed) { "Return to Chungus and try again." }
                        speechSettings.load(sharingReply)
                    }
                    else sharingReply(JSONObject().put("settings", speechSettings.save(message)))
                } catch (error: Exception) { reply(false, error.message ?: "Could not update speech settings.", null) }
            }
            "speech.start", "speech.command", "speech.state" -> {
                try {
                    val selected = server ?: error("Connect to your server first.")
                    if (type != "speech.state") {
                        check(activityResumed && hasWindowFocus()) { "Return to Chungus and try again." }
                        if (type == "speech.start") {
                            val androidVoice = if (message.has("androidVoice")) message.getJSONObject("androidVoice").let {
                                AndroidVoiceChoice(it.getString("engine"), it.getString("voice"))
                            } else null
                            ReadAloudService.start(this, selected.origin, message.getString("text"), message.getString("title"), message.optString("requestId", ""), androidVoice)
                        }
                        else {
                            val command = message.getString("command")
                            require(command in setOf("play", "pause", "previous", "next", "stop")) { "Unknown reading command." }
                            ReadAloudService.command(command, selected.origin)
                        }
                    }
                    sharingReply(JSONObject().put("state", ReadAloudService.snapshot(selected.origin)))
                } catch (error: Exception) { reply(false, error.message ?: "Could not control the reader.", null) }
            }
            "shortcut.pin" -> {
                try {
                    check(activityResumed && hasWindowFocus()) { "Return to Chungus and try again." }
                    chatShortcuts.pin(server ?: error("Connect to your server first."), message.getString("chatId"), message.getString("title"))
                    reply(true, "", null)
                } catch (error: Exception) { reply(false, error.message ?: "Could not create the chat shortcut.", null) }
            }
            "shortcut.pending" -> sharingReply(JSONObject().put("target", server?.let { chatShortcuts.payload(it) } ?: JSONObject.NULL))
            "shortcut.acknowledge" -> { chatShortcuts.acknowledge(message.getString("request")); reply(true, "", null) }
            "settings" -> { showSetup(); reply(true, "", null) }
            "notice" -> { toast(message.optString("message").take(180)); reply(true, "", null) }
            "share.text.begin", "share.text.chunk", "share.text.end", "share.text.abort" -> {
                try {
                    check(activityResumed && hasWindowFocus())
                    val transfer = message.optString("transfer")
                    when (type) {
                        "share.text.begin" -> reply(true, "", sharedText.begin(message.getInt("size")))
                        "share.text.chunk" -> { sharedText.append(transfer, message.getInt("offset"), message.getString("text")); reply(true, "", null) }
                        "share.text.end" -> shares.text(sharedText.finish(transfer), sharingReply)
                        else -> { sharedText.abort(transfer); reply(true, "", null) }
                    }
                } catch (_: Exception) {
                    sharedText.abort(message.optString("transfer"))
                    reply(false, "Could not share the text. Return to Chungus and try again.", null)
                }
            }
            "share.begin", "share.chunk", "share.end", "share.abort", "incoming.list", "incoming.read", "incoming.remove" -> shares.handle(type, message, sharingReply)
            "clipboard.begin", "clipboard.chunk", "clipboard.end", "clipboard.abort" -> {
                try {
                    check(activityResumed && hasWindowFocus()) { "Return to Chungus and try copying again." }
                    val transfer = message.optString("transfer")
                    when (type) {
                        "clipboard.begin" -> {
                            val started = clipboard.begin(message.getInt("size"))
                            reply(true, "", started)
                            return
                        }
                        "clipboard.chunk" -> clipboard.append(transfer, message.getInt("offset"), message.getString("text"))
                        "clipboard.end" -> clipboard.finish(transfer)
                        "clipboard.abort" -> clipboard.abort(transfer)
                    }
                    reply(true, "", null)
                } catch (_: Exception) {
                    clipboard.abort(message.optString("transfer"))
                    reply(false, "Could not copy the text. Return to Chungus and try again.", null)
                }
            }
            "export.begin" -> exports.begin(message, reply)
            "export.chunk", "export.end", "export.abort" -> exports.handle(type, message, reply)
            else -> reply(false, "Unknown operation.", null)
        }
    }

    private fun updateSystemBarColor() {
        val showPageColor = browser != null && setup.visibility != View.VISIBLE
        if (showPageColor) applySystemBarColor(pageBarColor, pageBottomColor)
        else applySystemBarColor(DEFAULT_BAR_COLOR, DEFAULT_BAR_COLOR)
    }

    private fun applySystemBarColor(top: Int, bottom: Int) {
        if (appliedBarColors == top to bottom) return
        appliedBarColors = top to bottom
        // The root's padding is drawn behind both transparent system bars.
        root.background = LayerDrawable(arrayOf(ColorDrawable(top), ColorDrawable(bottom))).apply {
            setLayerGravity(1, Gravity.BOTTOM)
            setLayerHeight(1, bottomInset)
        }
        fun dark(color: Int) = ColorUtils.calculateContrast(Color.BLACK, color) >= ColorUtils.calculateContrast(Color.WHITE, color)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = dark(top)
            isAppearanceLightNavigationBars = dark(bottom)
        }
    }

    private fun showSetup(message: String = "") {
        setup.visibility = View.VISIBLE
        progress.visibility = View.GONE
        resume.visibility = if (browser != null) View.VISIBLE else View.GONE
        status.text = message
        addressInput.clearFocus()
        refreshPage()
    }

    private fun closeSetup() {
        setup.visibility = View.GONE
        refreshPage()
    }

    private fun refreshPage() {
        updateSystemBarColor()
        updatePageLifecycle()
    }

    private fun goBack() {
        if (imeVisible) { hideKeyboard(); return }
        if (setup.visibility == View.VISIBLE) {
            if (browser != null) closeSetup() else moveTaskToBack(true)
            return
        }
        val view = browser ?: run { showSetup(); return }
        if (backPending) return
        backPending = true
        hideKeyboard() // Android can report the IME hidden while it is still on screen.
        view.evaluateJavascript("Boolean(window.ChungusAndroidClient?.back())") { handled ->
            backPending = false
            if (browser === view && handled != "true") moveTaskToBack(true)
        }
        view.postDelayed({ backPending = false }, 1000)
    }

    private fun hideKeyboard() { WindowInsetsControllerCompat(window, root).hide(WindowInsetsCompat.Type.ime()) }
    /** A field left focused in the background can come back with a keyboard that types nowhere. */
    private fun releaseInput() {
        val view = browser ?: return
        if (server?.trusts(view.url.orEmpty()) == true) view.evaluateJavascript("document.activeElement?.blur?.()", null)
        hideKeyboard()
        view.clearFocus()
    }
    private fun restoreInput() {
        val view = browser ?: return
        if (view.visibility != View.VISIBLE || setup.visibility == View.VISIBLE) return
        view.requestFocus()
        getSystemService(InputMethodManager::class.java).restartInput(view)
    }
    private fun toast(message: String) { Toast.makeText(this, message, Toast.LENGTH_LONG).show() }
    private fun openExternal(uri: Uri) {
        if (uri.scheme !in setOf("https", "http", "mailto", "tel")) return
        try { startActivity(Intent(Intent.ACTION_VIEW, uri)) } catch (_: Exception) { toast("No app is available to open this link.") }
    }
    private fun updatePageLifecycle(view: WebView? = browser) {
        val warm = activityResumed && view != null && browser === view &&
            server?.trusts(view.url.orEmpty()) == true && setup.visibility != View.VISIBLE
        SpeechEnginePool.foreground(applicationContext, speechWarmOwner, warm)
        if (view == null || browser !== view || server?.trusts(view.url.orEmpty()) != true) return
        view.evaluateJavascript("window.ChungusAndroidClient?.setForeground?.($activityResumed)", null)
        notifyKeyboard()
    }
    /** The page cannot tell a closed keyboard from the cursor left in its field. */
    private fun notifyKeyboard() {
        val view = browser ?: return
        if (server?.trusts(view.url.orEmpty()) == true) view.evaluateJavascript("window.ChungusAndroidClient?.setKeyboard?.($imeVisible)", null)
    }
    override fun onPause() {
        activityResumed = false
        LocalServerService.appVisible = false
        clipboard.cancel()
        sharedText.cancel()
        updatePageLifecycle()
        browser?.onPause()
        CookieManager.getInstance().flush()
        super.onPause()
    }
    override fun onStop() {
        releaseInput()
        super.onStop()
    }
    override fun onResume() {
        super.onResume()
        activityResumed = true
        LocalServerService.appVisible = true
        browser?.onResume()
        updatePageLifecycle()
        notifyChatShortcut()
    }
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) restoreInput()
    }
    override fun onDestroy() {
        SpeechEnginePool.release(speechWarmOwner)
        speechSettings.close()
        stopReadingObserver?.invoke(); stopReadingObserver = null
        clipboard.cancel()
        sharedText.cancel()
        shares.close()
        chooserCallback?.onReceiveValue(null); chooserCallback = null
        exports.close()
        browser?.let { (it.parent as? FrameLayout)?.removeView(it); it.destroy() }; browser = null
        super.onDestroy()
    }
    companion object {
        private const val SETTINGS_ACTION = "app.chungushub.android.SETTINGS"
        private const val DEFAULT_BAR_COLOR = 0xff121314.toInt()
        private val BAR_COLOR_PATTERN = Regex("#[0-9a-fA-F]{6}")
    }
}
