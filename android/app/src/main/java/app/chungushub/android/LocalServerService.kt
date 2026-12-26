package app.chungushub.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.net.InetSocketAddress
import java.net.Socket
import java.util.zip.ZipInputStream

/**
 * Runs the Chungus server inside the phone: the Bun binary shipped as `libbun.so`, on the
 * server bundle unpacked from assets. Only the `local` build type declares this service.
 */
class LocalServerService : Service() {
    private var process: Process? = null
    private var starting = false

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
                .directory(app).redirectErrorStream(true).redirectOutput(log)
            builder.environment().apply {
                put("HOME", filesDir.absolutePath)
                put("TMPDIR", cacheDir.absolutePath)
                put("CHUNGUS_LOCK_DIR", cacheDir.absolutePath)
                put("CHUNGUS_HOST", "127.0.0.1")
                put("CHUNGUS_PORT", PORT.toString())
                put("CHUNGUS_DATA_DIR", File(filesDir, "data").absolutePath)
                put("CHUNGUS_BACKUP_DIR", File(filesDir, "backups").absolutePath)
                put("CHUNGUS_NO_OPEN", "1")
            }
            val started = builder.start()
            process = started
            val deadline = System.currentTimeMillis() + 60_000
            while (!listening()) {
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

    private fun listening(): Boolean = runCatching {
        Socket().use { it.connect(InetSocketAddress("127.0.0.1", PORT), 500) }
    }.isSuccess

    private fun tail(log: File): String = if (log.isFile) log.readText().takeLast(1500) else ""

    private fun showNotification() {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Chungus server", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, javaClass).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_globe)
            .setContentTitle("Chungus is running on this phone")
            .setContentIntent(open)
            .addAction(0, "Stop", stop)
            .setOngoing(true)
            .build()
        val type = if (android.os.Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, 4242, notification, type)
    }

    override fun onDestroy() {
        process?.destroy()
        process = null
        super.onDestroy()
    }

    companion object {
        private const val PORT = 4242
        private const val CHANNEL = "local-server"
        private const val STOP = "app.chungushub.android.STOP_SERVER"
        const val URL = "http://127.0.0.1:$PORT/"
        private var listener: ((String?) -> Unit)? = null

        /** Start the server if needed; `ready` gets null once it answers, or the reason it could not. */
        fun start(context: Context, ready: (String?) -> Unit) {
            listener = ready
            ContextCompat.startForegroundService(context, Intent(context, LocalServerService::class.java))
        }
    }
}
