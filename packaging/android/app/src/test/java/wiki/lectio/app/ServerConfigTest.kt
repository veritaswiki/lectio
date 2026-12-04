package wiki.lectio.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerConfigTest {
    @Test
    fun normalizeValidHttpsAndHttpUrls() {
        assertEquals(
            "https://app.lectio.wiki",
            ServerConfig.normalizeServerUrl("https://app.lectio.wiki/"),
        )
        assertEquals(
            "https://notes.example.org",
            ServerConfig.normalizeServerUrl("notes.example.org"),
        )
        assertEquals(
            "http://192.168.1.20:4318",
            ServerConfig.normalizeServerUrl("http://192.168.1.20:4318/"),
        )
        assertEquals(
            "https://example.org/lectio",
            ServerConfig.normalizeServerUrl("https://example.org/lectio/"),
        )
    }

    @Test
    fun rejectUnsafeOrEmptyUrls() {
        assertNull(ServerConfig.normalizeServerUrl(""))
        assertNull(ServerConfig.normalizeServerUrl("   "))
        assertNull(ServerConfig.normalizeServerUrl("javascript:alert(1)"))
        assertNull(ServerConfig.normalizeServerUrl("file:///etc/passwd"))
        assertNull(ServerConfig.normalizeServerUrl("ftp://example.org"))
    }

    @Test
    fun sameOriginDetectionWorks() {
        assertTrue(ServerConfig.isSameOrigin("https://app.lectio.wiki/api/health", "https://app.lectio.wiki"))
        assertTrue(ServerConfig.isSameOrigin("https://app.lectio.wiki:443/#memory", "https://app.lectio.wiki"))
        assertFalse(ServerConfig.isSameOrigin("https://lectio.wiki/docs/", "https://app.lectio.wiki"))
        assertFalse(ServerConfig.isSameOrigin("http://app.lectio.wiki/", "https://app.lectio.wiki"))
    }

    @Test
    fun sanitizeFileNameBlocksTraversal() {
        assertEquals("vault-export.zip", ServerConfig.sanitizeFileName("../../vault-export.zip"))
        assertEquals("lectio-export.bin", ServerConfig.sanitizeFileName("   "))
        assertEquals("anki_cards.tsv", ServerConfig.sanitizeFileName("anki:cards.tsv"))
    }
}
