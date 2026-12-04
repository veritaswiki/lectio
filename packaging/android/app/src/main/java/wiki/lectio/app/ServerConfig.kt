package wiki.lectio.app

import java.net.URI

object ServerConfig {
    const val DEFAULT_SERVER_URL = "https://app.lectio.wiki"
    const val ACTION_SERVER_SETTINGS = "wiki.lectio.app.ACTION_SERVER_SETTINGS"
    private const val MAX_URL_LENGTH = 512

    fun normalizeServerUrl(raw: String?): String? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.length > MAX_URL_LENGTH) return null
        val withScheme = if (trimmed.contains("://")) trimmed else "https://$trimmed"
        val parsed = runCatching { URI(withScheme) }.getOrNull() ?: return null
        val scheme = parsed.scheme?.lowercase() ?: return null
        if (scheme != "https" && scheme != "http") return null
        val host = parsed.host?.trim().orEmpty()
        if (host.isEmpty()) return null
        if (parsed.port != -1 && (parsed.port < 1 || parsed.port > 65535)) return null
        val base = buildString {
            append(scheme).append("://").append(host)
            if (parsed.port != -1) append(":").append(parsed.port)
            val cleanPath = (parsed.rawPath ?: "").trimEnd('/')
            if (cleanPath.isNotEmpty() && cleanPath != "/") append(cleanPath)
        }
        return base
    }

    fun isSameOrigin(candidateUrl: String?, serverUrl: String): Boolean {
        if (candidateUrl.isNullOrBlank()) return false
        val target = runCatching { URI(candidateUrl) }.getOrNull() ?: return false
        val base = runCatching { URI(serverUrl) }.getOrNull() ?: return false
        val tScheme = target.scheme?.lowercase() ?: return false
        val bScheme = base.scheme?.lowercase() ?: return false
        if (tScheme != bScheme) return false
        if (!target.host.equals(base.host, ignoreCase = true)) return false
        return effectivePort(tScheme, target.port) == effectivePort(bScheme, base.port)
    }

    fun isSafeExternalUrl(candidateUrl: String?): Boolean {
        if (candidateUrl.isNullOrBlank()) return false
        val parsed = runCatching { URI(candidateUrl) }.getOrNull() ?: return false
        val scheme = parsed.scheme?.lowercase() ?: return false
        return (scheme == "https" || scheme == "http" || scheme == "mailto") && !parsed.host.isNullOrBlank()
    }

    fun sanitizeFileName(raw: String?, fallback: String = "lectio-export.bin"): String {
        val base = raw?.trim()?.substringAfterLast('/')?.substringAfterLast('\\').orEmpty()
        val cleaned = base.replace(Regex("[^A-Za-z0-9._\\-\\u4E00-\\u9FFF ]+"), "_").trim()
        return if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") fallback else cleaned.take(120)
    }

    private fun effectivePort(scheme: String, port: Int): Int =
        if (port != -1) port else if (scheme == "https") 443 else 80
}
