package com.orca.iptv

import org.junit.Assert.*
import org.junit.Test
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.io.IOException

class ResolverAuthTest {
    @Test fun retryOnlyTransientFailures() {
        for (code in listOf(408, 502, 503, 504, 524)) assertTrue(retryRelay(code))
        for (code in listOf(200, 206, 401, 403, 404, 416, 429)) assertFalse(retryRelay(code))
    }

    @Test fun localRoutesOnly() {
        for (ip in listOf("192.168.1.13","100.64.0.1","100.127.3.3","10.0.0.1","172.31.1.4")) assertTrue(privateMediaIp(ip))
        for (ip in listOf("localhost","100.128.0.1","127.0.0.1","172.32.2.2","192.168.1.256","10.1.1","169.254.169.254","010.0.0.1")) assertFalse(privateMediaIp(ip))
    }

    @Test fun dualAuth() {
        val api = resolverHeaders("id:secret:token", true)
        assertEquals("id", api["CF-Access-Client-Id"])
        assertEquals("secret", api["CF-Access-Client-Secret"])
        assertEquals("Bearer token", api["Authorization"])
        assertEquals(api - "Authorization", resolverHeaders("id:secret:token", true, true))
        assertEquals(api - "Authorization", resolverHeaders("id:secret", true))
        assertEquals(mapOf("Authorization" to "Bearer token"), resolverHeaders("token", false))
        assertTrue(resolverHeaders("", false).isEmpty())
    }

    @Test fun rejectInvalidAccess() {
        for ((key, secure) in listOf("id:secret" to false, "id:secret:token" to false,
                "id::token" to true, "id:secret:" to true)) {
            assertThrows(IOException::class.java) { resolverHeaders(key, secure) }
        }
    }

    @Test fun restrictMedia() {
        val base = "https://media.example".toHttpUrl()
        fun allowed(u: String) = isResolverStream(base, u.toHttpUrl())
        assertTrue(allowed("https://media.example/stream.m3u8?t=abc"))
        assertTrue(allowed("https://media.example/stream?t=abc"))
        assertFalse(allowed("http://media.example/stream?t=abc"))
        assertFalse(allowed("https://media.example:444/stream?t=abc"))
        assertFalse(allowed("https://media.example.evil.com/stream?t=abc"))
        assertFalse(allowed("https://media.example/segment.ts?t=abc"))
        assertFalse(allowed("https://media.example/stream"))
    }
}
