// Simulates the CI flow against the REAL tauri-cli 2.7.0 template shape:
// builds a fake gen/android (exactly what `tauri android init` generates),
// runs scripts/android-patch.mjs against it, then asserts:
//   - MainActivity.kt has NO `import app.tauri` (the v17 CI failure)
//   - MainActivity.kt compiles-shape: same package, `: TauriActivity()`, onWebViewCreate override
//   - NivaBridge.kt + PlayerActivity.kt present
//   - app/build.gradle.kts has media3 deps, manifest has PlayerActivity
//   - the script exits 0 and prints the expected log lines
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const mobile = new URL("clients/mobile/", root);
const sim = new URL("src-tauri/gen/android/", mobile);

// --- 1. build the fake gen/android (template shape from tauri-cli 2.7.0) ---
rmSync(sim, { recursive: true, force: true });
const appDir = new URL("app/", sim);
const pkgDir = new URL("src/main/java/app/niva/mobile/", appDir);
mkdirSync(pkgDir, { recursive: true });
// what `tauri android init` writes (template: package + MainActivity, no import)
writeFileSync(
  new URL("MainActivity.kt", pkgDir),
  `package app.niva.mobile\n\nimport android.os.Bundle\nimport androidx.activity.enableEdgeToEdge\n\nclass MainActivity : TauriActivity() {\n  override fun onCreate(savedInstanceState: Bundle?) {\n    enableEdgeToEdge()\n    super.onCreate(savedInstanceState)\n  }\n}\n`,
);
// settings.gradle with the tauri module symlink entry (like the real one)
writeFileSync(
  new URL("settings.gradle", sim),
  `apply from: 'tauri.settings.gradle'\ninclude ':app'\n`,
);
writeFileSync(new URL("tauri.settings.gradle", sim), `// empty\n`);
mkdirSync(new URL("src/main/", appDir), { recursive: true });
writeFileSync(
  new URL("src/main/AndroidManifest.xml", appDir),
  `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n  <application>\n  </application>\n</manifest>\n`,
);
// app/build.gradle.kts — template shape (tauri-cli 2.7.0), kotlinOptions INSIDE android{}? No:
// 2.7.0 has top-level kotlin block per the patch script's step-7 note.
writeFileSync(
  new URL("build.gradle.kts", appDir),
  `plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.android")\n}\n\nandroid {\n  compileSdk = 34\n  namespace = "app.niva.mobile"\n  defaultConfig {\n    minSdk = 24\n    targetSdk = 34\n  }\n  buildTypes {\n    release {\n      optimization {\n        keepRules = emptyList()\n      }\n    }\n  }\n  compileOptions {\n    sourceCompatibility = JavaVersion.VERSION_17\n    targetCompatibility = JavaVersion.VERSION_17\n  }\n  buildFeatures {\n  }\n}\n\nkotlin {\n  compilerOptions {\n  }\n}\n\ndependencies {\n  implementation("androidx.appcompat:appcompat:1.6.1")\n  implementation(project(":tauri"))\n}\n`,
);
// gradle.properties with the three AGP9 flags the CLI writes
writeFileSync(
  new URL("gradle.properties", sim),
  `# Our old plugin template had a bug that caused missing \`consumer-rules.pro\` files\n# so we have to disable it for now.\n# See https://github.com/tauri-apps/tauri/pull/15828#issuecomment-2790000000\nandroid.proguard.failOnMissingFiles=false\n# Keeping Gradle 9 compatible with current plugins\n# TODO: Remove this in v3\nandroid.builtInKotlin=false\nandroid.newDsl=false\n`,
);

// --- 2. run the patch script TWICE (idempotency: the CI tree can be re-patched) ---
let out = "";
try {
  out = execFileSync("node", ["scripts/android-patch.mjs"], { cwd: new URL(".", root), encoding: "utf8" });
  out += "\n[second run]\n" + execFileSync("node", ["scripts/android-patch.mjs"], { cwd: new URL(".", root), encoding: "utf8" });
} catch (e) {
  console.error("PATCH SCRIPT FAILED:\n" + (e.stdout || "") + (e.stderr || ""));
  process.exit(1);
}
console.log("--- patch output ---\n" + out);

// --- 3. assertions ---
const assert = (cond, msg) => {
  if (!cond) {
    console.error("ASSERT FAIL: " + msg);
    process.exit(1);
  }
  console.log("ok: " + msg);
};

const main = readFileSync(new URL("MainActivity.kt", pkgDir), "utf8");
assert(!/^import\s+app\.tauri/m.test(main), "MainActivity.kt has NO `import app.tauri.*` STATEMENT (the CI killer)");
assert(/^package app\.niva\.mobile$/m.test(main), "MainActivity.kt keeps the app package");
assert(/class MainActivity : TauriActivity\(\)/.test(main), "MainActivity extends same-package TauriActivity");
assert(/override fun onWebViewCreate/.test(main), "MainActivity installs the NivaAndroid bridge in onWebViewCreate");
assert(/addJavascriptInterface\(NivaBridge\(this\), "NivaAndroid"\)/.test(main), "NivaAndroid interface registered");
assert(!/MainActivity\.tauri2-12/.test(out), "no legacy-variant logic left");
assert(readFileSync(new URL("NivaBridge.kt", pkgDir), "utf8").length > 0, "NivaBridge.kt copied");
assert(readFileSync(new URL("PlayerActivity.kt", pkgDir), "utf8").length > 0, "PlayerActivity.kt copied");

const gradleOut = readFileSync(new URL("build.gradle.kts", appDir), "utf8");
assert(gradleOut.includes("androidx.media3:media3-exoplayer:1.4.1"), "media3-exoplayer dependency injected");
assert(
  (gradleOut.match(/androidx\.media3/g) || []).length === 2,
  "media3 injected EXACTLY once (idempotent double run)",
);
assert(
  gradleOut.includes("import com.android.build.api.dsl.ApplicationExtension"),
  "app module migrated to configure<ApplicationExtension> (AGP 9 DSL)",
);

const manifest = readFileSync(new URL("src/main/AndroidManifest.xml", appDir), "utf8");
assert(manifest.includes('android:name=".PlayerActivity"'), "PlayerActivity registered in the manifest");

const props = readFileSync(new URL("gradle.properties", sim), "utf8");
// cold-cache path: tauri module absent → failOnMissingFiles=false must be KEPT
assert(/^android\.proguard\.failOnMissingFiles=false$/m.test(props), "cold cache: failOnMissingFiles=false kept (no tauri module yet)");

console.log("\nALL ASSERTIONS PASSED — patch output is CI-clean against the tauri-cli 2.7.0 template shape.");
rmSync(sim, { recursive: true, force: true });
