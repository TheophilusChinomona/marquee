package com.orca.iptv

import android.content.Context
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import java.io.IOException
import java.net.HttpURLConnection
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient

internal fun resolverHeaders(key: String, secure: Boolean, media: Boolean = false): Map<String,String> {
    val parts = key.trim().split(':', limit = 3).map { it.trim() }
    if (parts.size == 1) return if (media || parts.first().isBlank()) emptyMap()
        else mapOf("Authorization" to "Bearer ${parts.first()}")
    if (!secure || parts.any { it.isEmpty() || it.any { ch -> ch.code !in 33..126 } }) {
        throw IOException("Cloudflare credentials require HTTPS and complete fields")
    }
    return buildMap {
        put("CF-Access-Client-Id", parts[0])
        put("CF-Access-Client-Secret", parts[1])
        if (!media && parts.size == 3) put("Authorization", "Bearer ${parts[2]}")
    }
}

internal fun applyResolverAuth(connection: HttpURLConnection, key: String) {
    connection.instanceFollowRedirects = false
    resolverHeaders(key, connection.url.protocol == "https").forEach { (name, value) ->
        connection.setRequestProperty(name, value)
    }
}

internal fun isResolverStream(base: HttpUrl, target: HttpUrl): Boolean =
    base.isHttps && target.isHttps && base.host == target.host && base.port == target.port &&
        target.encodedPath in setOf("/stream", "/stream.m3u8") && target.queryParameter("t") != null

internal fun retryRelay(status: Int) = status in setOf(408, 502, 503, 504, 524)

internal fun resolverMediaFactory(context: Context, url: String): DefaultMediaSourceFactory? {
    val base = Prefs.resolverBase(context).toHttpUrlOrNull() ?: return null
    val key = Prefs.resolverKey(context)
    if (':' !in key || !isResolverStream(base, url.toHttpUrlOrNull() ?: return null)) return null
    // Network interceptors run once per hop. Redirects and external HLS segments
    // never inherit credentials that were added for a signed relay request.
    val privateMedia = PrivateMedia(base, key)
    val client = OkHttpClient.Builder()
        .connectTimeout(10, java.util.concurrent.TimeUnit.SECONDS)
        .readTimeout(40, java.util.concurrent.TimeUnit.SECONDS)
        .addInterceptor { chain ->
            // Only retry before delivery starts. Media3 owns mid-stream recovery.
            val request = chain.request()
            val first = try {
                privateMedia.open(request) ?: chain.proceed(request)
            } catch (timeout: java.net.SocketTimeoutException) {
                if (chain.call().isCanceled()) throw timeout
                null
            }
            if (first != null && !retryRelay(first.code)) return@addInterceptor first
            first?.close()
            if (chain.call().isCanceled()) throw IOException("Cancelled")
            privateMedia.open(request) ?: chain.proceed(request)
        }.addNetworkInterceptor { chain ->
            val request = chain.request()
            if (!isResolverStream(base, request.url)) return@addNetworkInterceptor chain.proceed(request)
            val builder = request.newBuilder()
            resolverHeaders(key, secure = true, media = true).forEach { (k, v) -> builder.header(k, v) }
            chain.proceed(builder.build())
        }.build()
    return DefaultMediaSourceFactory(DefaultDataSource.Factory(context, OkHttpDataSource.Factory(client)))
}
