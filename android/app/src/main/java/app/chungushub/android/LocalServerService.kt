package app.chungushub.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.File
import org.json.JSONObject
import java.security.SecureRandom
import java.util.zip.ZipInputStream

/**
 * Runs the Chungus server inside the phone: the Bun binary shipped as `libbun.so`, on the
 * server bundle unpacked from assets.
 */
class LocalServerService : Service() {
    private var process: Process? = null
    private var starting = false
    @Volatile private var stopped = false
    private val awake by lazy {
        getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Chungus:generation")
            .apply { setReferenceCounted(false) }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        showNotification()
        if (!starting && process?.isAlive != true) {
            starting = true
            Thread { boot() }.start()
        } else if (!starting) finish(null)
        return START_NOT_STICKY
    }

    private fun boot() {
        val error = runCatching {
            val app = unpack()
            val binary = File(applicationInfo.nativeLibraryDir, "libbun.so")
            val log = File(filesDir, "server.log")
            val builder = ProcessBuilder(binary.absolutePath, File(app, "server.js").absolutePath)
                .directory(app).redirectErrorStream(true)
            builder.environment().apply {
                put("HOME", filesDir.absolutePath)
                put("TMPDIR", cacheDir.absolutePath)
                put("CHUNGUS_LOCK_DIR", cacheDir.absolutePath)
                put("CHUNGUS_HOST", "127.0.0.1")
                put("CHUNGUS_PORT", PORT.toString())
                put("CHUNGUS_DATA_DIR", File(filesDir, "data").absolutePath)
                put("CHUNGUS_BACKUP_DIR", File(filesDir, "backups").absolutePath)
                put("CHUNGUS_NO_OPEN", "1")
                token = newToken()
                put("CHUNGUS_APP_TOKEN", token)
            }
            val started = builder.start()
            process = started
            // Stop may have been pressed while the files were still being unpacked.
            if (stopped) started.destroy()
            log.writeText("")
            Thread { follow(started, log) }.start()
            val deadline = System.currentTimeMillis() + 60_000
            // Wait for our own process to announce itself. A port that answers proves nothing:
            // another app could be holding it, and would be handed the secret.
            while (!(log.isFile && log.readText().contains(READY_LINE))) {
                check(started.isAlive) { "The server stopped (exit ${started.exitValue()}).\n${tail(log)}" }
                check(System.currentTimeMillis() < deadline) { "The server did not answer in time.\n${tail(log)}" }
                Thread.sleep(200)
            }
        }.exceptionOrNull()
        Handler(Looper.getMainLooper()).post {
            starting = false
            if (error != null) Log.e("ChungusServer", "Could not start the server", error)
            finish(error?.message)
            if (error != null) stopSelf()
        }
    }

    /** Keep the server's output in the log, and the CPU awake only while it is generating. */
    private fun follow(server: Process, log: File) {
        runCatching {
            server.inputStream.bufferedReader().useLines { lines ->
                lines.forEach { line ->
                    when (line) {
                        BUSY_LINE -> awake.acquire(WAKE_LIMIT_MS)
                        IDLE_LINE -> sleep()
                        else -> if (line.startsWith(REPLY_LINE)) notifyReply(line.removePrefix(REPLY_LINE))
                            else log.appendText(line + "\n")
                    }
                }
            }
        }.onFailure { Log.w("ChungusServer", "Stopped reading the server output", it) }
        sleep() // The server is gone, so nothing is generating.
    }

    /** Tell the reader a chat reply is ready, unless they are already looking at the app. */
    private fun notifyReply(json: String) {
        if (appVisible) return
        runCatching {
            val reply = JSONObject(json)
            val name = reply.getString("name").replace(Regex("[\\p{Cntrl}]"), " ").trim().take(120).ifBlank { "Chat" }
            val target = ChatShortcutTarget(ServerAddress.parse(URL).origin, reply.getString("chatId"), name)
            val manager = getSystemService(NotificationManager::class.java)
            // High importance is what pops up. Android never raises it on an existing channel,
            // so this one has a new ID and the quieter one is removed.
            manager.deleteNotificationChannel("replies")
            manager.createNotificationChannel(NotificationChannel(REPLIES, "Replies", NotificationManager.IMPORTANCE_HIGH))
            val open = PendingIntent.getActivity(this, 0, ChatShortcuts.openIntent(this, target),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            // One per chat: a newer reply replaces the older notice.
            manager.notify(target.shortcutId, REPLY_ID, NotificationCompat.Builder(this, REPLIES)
                .setSmallIcon(R.drawable.ic_stat_chungus)
                .setLargeIcon(BitmapFactory.decodeResource(resources, R.mipmap.chungus))
                .setContentTitle(name)
                .setContentText(if (reply.getBoolean("ok")) "Come back, your reply is ready!" else "The reply could not be generated")
                .setContentIntent(open)
                .setAutoCancel(true)
                // A group of its own keeps it from being bundled under the server's notice.
                .setGroup(target.shortcutId)
                .build())
        }.onFailure { Log.w("ChungusServer", "Could not notify about a reply", it) }
    }

    private fun sleep() { if (awake.isHeld) awake.release() }

    private fun finish(error: String?) {
        val waiting = listener
        listener = null
        waiting?.invoke(error)
    }

    /** Program files only. Chats and settings live in `files/data` and are never touched here. */
    private fun unpack(): File {
        val app = File(filesDir, "server")
        val version = assets.open("server.version").bufferedReader().use { it.readText() }
        val stamp = File(app, ".version")
        if (stamp.isFile && stamp.readText() == version) return app
        check(!app.exists() || app.deleteRecursively()) { "Could not replace the old server files." }
        ZipInputStream(assets.open("server.zip").buffered()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                val file = File(app, entry.name)
                check(file.canonicalPath.startsWith(app.canonicalPath + File.separator)) { "Unsafe path in the server files." }
                if (entry.isDirectory) continue
                file.parentFile?.mkdirs()
                file.outputStream().use { zip.copyTo(it) }
            }
        }
        stamp.writeText(version)
        return app
    }

    private fun newToken(): String = ByteArray(32).also { SecureRandom().nextBytes(it) }
        .joinToString("") { "%02x".format(it) }

    private fun tail(log: File): String = if (log.isFile) log.readText().takeLast(1500) else ""

    private fun showNotification() {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Chungus server", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, javaClass).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_chungus)
            .setContentTitle("Chungus is running")
            .setContentIntent(open)
            .addAction(0, "Stop", stop)
            .setOngoing(true)
            .build()
        val type = if (android.os.Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, 4242, notification, type)
    }

    override fun onDestroy() {
        stopped = true
        process?.destroy()
        process = null
        sleep()
        super.onDestroy()
    }

    companion object {
        const val PORT = 4242
        // Printed by server/host-activity.ts. The limit covers a generation that never ends.
        private const val BUSY_LINE = "[host] generating"
        private const val IDLE_LINE = "[host] idle"
        private const val REPLY_LINE = "[host] reply "
        private const val REPLIES = "replies-popup"
        private const val REPLY_ID = 4243
        /** Set by the activity, so nothing is announced to someone already reading. */
        @Volatile var appVisible = false
        private const val WAKE_LIMIT_MS = 30 * 60 * 1000L
        private const val CHANNEL = "local-server"
        private const val STOP = "app.chungushub.android.STOP_SERVER"
        const val URL = "http://127.0.0.1:$PORT/"
        private const val READY_LINE = "ChungusHub server running"
        @Volatile private var token = ""

        /** The secret the running server asks of every request, for the app's own WebView. */
        fun cookie(): String = "chungus_app=$token; Path=/; HttpOnly; SameSite=Strict"
        private var listener: ((String?) -> Unit)? = null

        /** False on a phone without ARM64, and in a build made without the server payload. */
        fun available(context: Context): Boolean =
            File(context.applicationInfo.nativeLibraryDir, "libbun.so").isFile &&
                context.assets.list("")?.contains("server.zip") == true

        fun stop(context: Context) {
            listener = null
            context.stopService(Intent(context, LocalServerService::class.java))
        }

        /** Start the server if needed; `ready` gets null once it answers, or the reason it could not. */
        fun start(context: Context, ready: (String?) -> Unit) {
            listener = ready
            ContextCompat.startForegroundService(context, Intent(context, LocalServerService::class.java))
        }
    }
}
