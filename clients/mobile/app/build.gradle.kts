plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.niva.mobile"
    compileSdk = 34

    defaultConfig {
        applicationId = "app.niva.mobile"
        minSdk = 26
        targetSdk = 34
        versionCode = (System.getenv("NIVA_VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("NIVA_VERSION_NAME") ?: "0.1.0"
    }

    // Stable signing so CI builds can be installed over each other (updates).
    // Provide NIVA_KEYSTORE_FILE / NIVA_KEYSTORE_PASSWORD / NIVA_KEY_ALIAS /
    // NIVA_KEY_PASSWORD (CI: `node scripts/android-keystore.mjs` sets the secrets).
    // Without them: debug builds use the throwaway debug key, release is unsigned.
    val ksPath = System.getenv("NIVA_KEYSTORE_FILE")
    val nivaSigning = if (!ksPath.isNullOrBlank() && file(ksPath).exists()) {
        signingConfigs.create("niva") {
            storeFile = file(ksPath)
            storePassword = System.getenv("NIVA_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("NIVA_KEY_ALIAS")
            keyPassword = System.getenv("NIVA_KEY_PASSWORD")
        }
    } else null

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (nivaSigning != null) signingConfig = nivaSigning
        }
        debug {
            if (nivaSigning != null) signingConfig = nivaSigning
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.12.0")
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation("com.google.android.material:material:1.11.0")

    // Native playback — Media3 / ExoPlayer (progressive + HLS).
    implementation("androidx.media3:media3-exoplayer:1.3.1")
    implementation("androidx.media3:media3-exoplayer-hls:1.3.1")
    implementation("androidx.media3:media3-ui:1.3.1")

    // HTTP for the Connect-JSON API.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
