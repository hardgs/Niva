package app.niva.mobile

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Connect-JSON client for niva.v1.Api.
 *
 * POST {server}/niva.v1.Api/{Method}
 *   content-type: application/json
 *   connect-protocol-version: 1
 *   authorization: Bearer <access token>
 */
class NivaApi(private val server: String, private val accessToken: String? = null) {

    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    private val jsonType = "application/json; charset=utf-8".toMediaType()

    fun call(method: String, body: JSONObject): JSONObject {
        val builder = Request.Builder()
            .url("${server.trimEnd('/')}/niva.v1.Api/$method")
            .header("connect-protocol-version", "1")
            .post(body.toString().toRequestBody(jsonType))
        if (!accessToken.isNullOrBlank()) {
            builder.header("Authorization", "Bearer $accessToken")
        }
        client.newCall(builder.build()).execute().use { resp ->
            val text = resp.body?.string() ?: "{}"
            if (resp.code == 401) throw Unauthorized("Session expired")
            if (!resp.isSuccessful) {
                throw IOException("Niva API $method failed: HTTP ${resp.code} ${text.take(200)}")
            }
            return JSONObject(text)
        }
    }

    /** Thrown on HTTP 401 so callers can refresh and retry. */
    class Unauthorized(message: String) : IOException(message)

    /**
     * Authenticated GET on a REST route (e.g. /api/skip/tt123?duration=5400).
     * Returns the parsed JSON body.
     */
    fun rest(path: String): JSONObject {
        val builder = Request.Builder()
            .url("${server.trimEnd('/')}${path.ifEmpty { "/" }}")
            .get()
        if (!accessToken.isNullOrBlank()) {
            builder.header("Authorization", "Bearer $accessToken")
        }
        client.newCall(builder.build()).execute().use { resp ->
            val text = resp.body?.string() ?: "{}"
            if (resp.code == 401) throw Unauthorized("Session expired")
            if (!resp.isSuccessful) {
                throw IOException("Niva REST $path failed: HTTP ${resp.code} ${text.take(200)}")
            }
            return JSONObject(text)
        }
    }

    /**
     * Rotate tokens via POST /api/refresh (x-niva-refresh header). The server
     * revokes the old refresh token, so the returned pair MUST be stored.
     * Returns (access, refresh) or null when the refresh token was rejected.
     */
    fun refresh(refreshToken: String): Pair<String, String>? {
        val request = Request.Builder()
            .url("${server.trimEnd('/')}/api/refresh")
            .header("x-niva-refresh", refreshToken)
            .post("{}".toRequestBody(jsonType))
            .build()
        client.newCall(request).execute().use { resp ->
            if (!resp.isSuccessful) return null
            val body = JSONObject(resp.body?.string() ?: return null)
            val access = body.optString("access_token", "")
            val refresh = body.optString("refresh_token", "").ifBlank { refreshToken }
            return if (access.isBlank()) null else access to refresh
        }
    }

    companion object {
        /**
         * Platform sign-in: username + password ONLY (no third-party OAuth).
         * Native clients send `x-niva-client: native` and receive both tokens
         * in the JSON body. Returns (access, refresh).
         */
        fun login(server: String, username: String, password: String): Pair<String, String> {
            val request = Request.Builder()
                .url("${server.trimEnd('/')}/api/auth/login")
                .header("x-niva-client", "native")
                .post(
                    JSONObject()
                        .put("username", username)
                        .put("password", password)
                        .toString()
                        .toRequestBody(jsonType),
                )
                .build()
            OkHttpClient().newCall(request).execute().use { resp ->
                val text = resp.body?.string() ?: "{}"
                val body = JSONObject(text)
                if (!resp.isSuccessful) {
                    throw IOException(body.optString("message", "Sign-in failed (HTTP ${resp.code})"))
                }
                val access = body.optString("access_token", "")
                val refresh = body.optString("refresh_token", "")
                if (access.isBlank()) throw IOException("Sign-in response had no access token")
                return access to refresh
            }
        }

        /** Full streaming URL for a signed token response {url, token}. */
        fun streamUrl(server: String, url: String, token: String): String {
            val sep = if (url.contains('?')) "&" else "?"
            return server.trimEnd('/') + url + sep + "t=" + token
        }
    }
}
