package app.niva.mobile

import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import kotlin.concurrent.thread

/**
 * Platform sign-in: username + password ONLY.
 *
 * The old WebView OAuth login (Google / GitHub) was removed — the v6 product
 * model signs every native client in against the backend with a plain
 * username + password (POST /api/auth/login, `x-niva-client: native`), and
 * Google/GitHub exist only as per-account "Connect to …" service buttons on
 * the website's Settings page.
 */
class LoginActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_login)
        setTitle(R.string.login_title)

        val server = intent.getStringExtra(MainActivity.EXTRA_SERVER) ?: ""
        val user = findViewById<EditText>(R.id.usernameInput)
        val pass = findViewById<EditText>(R.id.passwordInput)
        val error = findViewById<android.widget.TextView>(R.id.loginError)
        val btn = findViewById<Button>(R.id.btnSignIn)

        btn.setOnClickListener {
            val username = user.text.toString().trim()
            val password = pass.text.toString()
            if (server.isBlank()) {
                error.text = getString(R.string.error_no_server)
                return@setOnClickListener
            }
            if (username.isEmpty() || password.isEmpty()) {
                error.text = getString(R.string.error_missing_credentials)
                return@setOnClickListener
            }
            error.text = ""
            btn.isEnabled = false
            thread {
                try {
                    val (access, refresh) = NivaApi.login(server, username, password)
                    getSharedPreferences("niva", MODE_PRIVATE)
                        .edit()
                        .putString(MainActivity.KEY_SERVER, server)
                        .putString(MainActivity.KEY_AT, access)
                        .putString(MainActivity.KEY_RT, refresh)
                        .apply()
                    runOnUiThread {
                        Toast.makeText(this, getString(R.string.signed_in), Toast.LENGTH_SHORT).show()
                        setResult(RESULT_OK)
                        finish()
                    }
                } catch (e: Exception) {
                    runOnUiThread {
                        btn.isEnabled = true
                        error.text = e.message ?: getString(R.string.sign_in_failed)
                    }
                }
            }
        }
    }
}
