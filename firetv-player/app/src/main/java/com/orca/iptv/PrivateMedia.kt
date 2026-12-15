package com.orca.iptv

import android.util.Base64
import android.util.Log
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Proxy
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

internal fun privateMediaIp(ip: String): Boolean {
    val octets = ip.split('.').map { it.toIntOrNull() ?: return false }
    return octets.size == 4 && octets.all { it in 0..255 } && octets.joinToString(".") == ip &&
        (octets[0] == 10 || octets[0] == 192 && octets[1] == 168 ||
            octets[0] == 172 && octets[1] in 16..31 ||
            octets[0] == 100 && octets[1] in 64..127)
}

// Per player, load the private trust anchor only through the authenticated public HTTPS API.
// Hostname checks remain enabled. No global trust changes or credentials on the media socket.
internal class PrivateMedia(private val base: HttpUrl, private val key: String) {
    @Volatile private var hosts = emptyList<String>()
    private var checked = false
    @Volatile private var preferred: String? = null
    private lateinit var client: OkHttpClient

    @Synchronized private fun discover() {
        if (checked) return
        val url = base.newBuilder().addPathSegments("v1/media-route").build().toUrl()
        val c = url.openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 4000
            c.readTimeout = 6000
            applyResolverAuth(c,key)
            if (c.responseCode == 404) { checked = true; return }
            if (c.responseCode != 200) throw IOException("Media route unavailable")
            val data = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
            val addresses = data.getJSONArray("hosts")
            val routes = (0 until addresses.length()).map { addresses.getString(it) }
            if (routes.size !in 1..2 || routes.any { !privateMediaIp(it) } || data.getInt("port") != 8445)
                throw IOException("Invalid private route")
            val der = Base64.decode(data.getString("certificate"),Base64.DEFAULT)
            val leaf = CertificateFactory.getInstance("X.509").generateCertificate(der.inputStream()) as X509Certificate
            leaf.checkValidity()
            val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                load(null,null)
                setCertificateEntry("media",leaf)
            }
            val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
                init(store)
            }.trustManagers.filterIsInstance<X509TrustManager>().single()
            val tls = SSLContext.getInstance("TLS").apply { init(null,arrayOf(trust),null) }
            client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY)
                .sslSocketFactory(tls.socketFactory,trust)
                .followRedirects(false).retryOnConnectionFailure(false)
                .connectTimeout(2,TimeUnit.SECONDS).readTimeout(40,TimeUnit.SECONDS).build()
            hosts = routes
            checked = true
        } catch (e: Exception) { throw IOException("Cannot verify home media route",e) }
        finally { c.disconnect() }
    }

    // Return null only for older resolvers or unrelated external streams.
    fun open(request: Request): Response? {
        val url = request.url
        if (!isResolverStream(base,url) && !(url.host in hosts && url.port==8445 && url.isHttps &&
                url.encodedPath in listOf("/stream","/stream.m3u8") && url.queryParameter("t")!=null)) return null
        discover()
        if (hosts.isEmpty()) return null
        for (host in hosts.sortedBy { it != preferred }) {
            val target = url.newBuilder().host(host).port(8445).build()
            val clean = Request.Builder().url(target)
            for (name in listOf("Range","If-Range","Accept","User-Agent")) request.header(name)?.let { clean.header(name,it) }
            try {
                val response = client.newCall(clean.build()).execute()
                preferred = host
                Log.i("MarqueePlayback","route=" + (if(host.startsWith("100.")) "tailscale" else "lan-tls") + " status=" + response.code)
                return response
            } catch (e: java.net.SocketTimeoutException) {
                if (preferred == host) throw e
            } catch (_: IOException) { /* another pinned route may still be reachable */ }
        }
        throw IOException("Connect to home Wi-Fi or Tailscale to play this stream")
    }
}
