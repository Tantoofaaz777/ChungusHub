package app.chungushub.android

import java.net.URI
import java.util.Locale

data class ServerAddress(val url: String, val origin: String) {
    fun trusts(value: String): Boolean = runCatching { originOf(URI(value)) == origin }.getOrDefault(false)

    companion object {
        fun parse(input: String): ServerAddress {
            val trimmed = input.trim()
            require(trimmed.isNotEmpty()) { "Enter the server address." }
            val uri = URI(if (trimmed.contains("://")) trimmed else "https://$trimmed").parseServerAuthority()
            require(uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null) {
                "Use the HTTPS address without credentials, query parameters or fragments."
            }
            val origin = originOf(uri)
            require(origin != null) { "Enter a valid HTTPS address." }
            val path = uri.normalize().rawPath.orEmpty().ifEmpty { "/" }
            return ServerAddress(origin + path, origin)
        }

        private fun originOf(uri: URI): String? {
            val host = uri.host?.lowercase(Locale.ROOT) ?: return null
            // Plain HTTP is for the server running inside the phone, and nothing else.
            val scheme = uri.scheme?.lowercase(Locale.ROOT)
            val loopback = scheme == "http" && host == "127.0.0.1" && uri.port == LocalServerService.PORT
            if ((scheme != "https" && !loopback) || uri.rawUserInfo != null) return null
            if (host.isBlank() || uri.port == 0 || uri.port < -1 || uri.port > 65535) return null
            val defaultPort = if (loopback) 80 else 443
            return "$scheme://$host" + if (uri.port == -1 || uri.port == defaultPort) "" else ":${uri.port}"
        }
    }
}

/** Used only as a suggested document name; the Android picker owns the destination. */
fun safeFilename(input: String): String = input.substringAfterLast('/').substringAfterLast('\\')
    .replace(Regex("[\\p{Cntrl}:*?\"<>|]"), "_").trim().take(180).ifBlank { "chungus-export" }
