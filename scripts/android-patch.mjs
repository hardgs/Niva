// Injects the Niva Android native layer into the Tauri-generated Android
// project (clients/mobile/src-tauri/gen/android):
//   1. MainActivity.kt (extends TauriActivity, installs the NivaAndroid JS
//      bridge) — OFFICIAL TEMPLATE SHAPE (v18, facts re-verified against the
//      actual crates): `TauriActivity` has NEVER been in the `app.tauri`
//      Gradle library in ANY tauri 2.x release (diffed 2.0.0 → 2.13.0). It
//      ships as a codegen template (tauri crate mobile/android-codegen/
//      TauriActivity.kt, `package {{package}}`) that the tauri crate's
//      build.rs renders into the APP's own package during the Android Rust
//      build (WRY_ANDROID_KOTLIN_FILES_OUT_DIR → app/src/main/java/
//      <package>/generated/), extending wry's codegen'd WryActivity (which
//      declares `open fun onWebViewCreate` — our override is valid).
//      MainActivity therefore extends it from the SAME package with NO
//      import — `import app.tauri.TauriActivity` is an Unresolved reference
//      and was the v17 CI failure. No version detection, no legacy variant:
//      the shape is identical for every tauri 2.x.
//   2. NivaBridge.kt   (window.NivaAndroid.play / .toast)
//   3. PlayerActivity.kt (Media3/ExoPlayer full-screen playback)
//   4. app/build.gradle.kts += androidx.media3 dependencies
//   5. AndroidManifest.xml += PlayerActivity (black fullscreen, sensor landscape)
//   6. gradle.properties — AGP 9 deprecation hygiene (see below)
//   7. app/build.gradle.kts — migrate the deprecated `android { }` accessor to
//      `configure<ApplicationExtension> { }` (AGP 9 new DSL). This kills the
//      `'fun Project.android(configure: Action<BaseAppModuleExtension>)' is
//      deprecated` warning in OUR app module (the one the CI log points at,
//      line 17 of the generated template) while `android.newDsl=false` stays
//      in gradle.properties for the upstream tauri/opener modules.
//
// `tauri android init` owns the generated project — this script only patches
// it, so the flow is: `tauri android init` → `node scripts/android-patch.mjs`
// → `tauri android build`. Zero dependencies.
//
// AGP 9 note (v12): `tauri android init` writes three deprecated flags into
// gradle.properties:
//   android.proguard.failOnMissingFiles=false   ← removed here (tauri-cli
//     ≥2.0 ships consumer-rules.pro with the `tauri` Gradle module, so the
//     fail-on-missing default (true) is safe for fresh projects; we also
//     create the file defensively).
//   android.builtInKotlin=false                 ← KEPT: every generated
//     module (app, tauri lib, tauri plugins) still applies
//     org.jetbrains.kotlin.android; flipping to AGP's built-in Kotlin breaks
//     the build until Tauri migrates (their own TODO says "Remove this in v3").
//   android.newDsl=false                        ← KEPT: the buildSrc RustPlugin
//     already uses ApplicationExtension, but the upstream tauri/opener Gradle
//     modules still rely on the legacy extension; flipping breaks them.
//     Keeping it means the generated `android {}` accessor in THOSE modules
//     resolves to the legacy BaseAppModuleExtension and AGP prints one
//     deprecation warning per module — upstream noise, NOT a build failure,
//     and gone with Tauri v3. OUR app module is migrated off the deprecated
//     accessor in step 7 below, so its warning disappears today.
//
// Step 7 note (v14): `configure<ApplicationExtension> { … }` resolves the
// extension BY TYPE from the ExtensionContainer — the registered AGP object
// implements both the legacy and the new DSL interfaces — so it works
// regardless of android.newDsl and never calls the deprecated Kotlin
// accessor function. The tauri-cli 2.13 template's `android { }` block only
// uses members that exist on the new interface (compileSdk, namespace,
// defaultConfig, buildTypes incl. `optimization`, compileOptions,
// buildFeatures) and already places `kotlin { compilerOptions { } }` at the
// top level, so the swap is safe there; templates that still embed
// `kotlinOptions` inside the android block are left untouched (guarded).
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";

const mobileRoot = new URL("../clients/mobile/", import.meta.url);
const patchDir = new URL("android-patch/", mobileRoot);
const genApp = new URL("src-tauri/gen/android/app/", mobileRoot);
const pkgDir = new URL("src/main/java/app/niva/mobile/", genApp);

if (!existsSync(genApp)) {
  console.error(
    "gen/android not found — run `npx @tauri-apps/cli android init` in clients/mobile first.",
  );
  process.exit(1);
}

// 1-3. Kotlin sources. Copied FILE BY FILE — copying the whole patch folder
//      would compile stray extra declarations into one package. MainActivity
//      is always written AS MainActivity.kt so a previously-patched tree
//      (e.g. the pre-v17 one that still carried the broken import) gets
//      overwritten cleanly.
mkdirSync(pkgDir, { recursive: true });
cpSync(new URL("NivaBridge.kt", patchDir), new URL("NivaBridge.kt", pkgDir));
cpSync(new URL("PlayerActivity.kt", patchDir), new URL("PlayerActivity.kt", pkgDir));
cpSync(new URL("MpvEngine.kt", patchDir), new URL("MpvEngine.kt", pkgDir));
cpSync(new URL("MpvActivity.kt", patchDir), new URL("MpvActivity.kt", pkgDir));
// libmpv needs Android 8+, and its JNI callbacks must survive R8.
writeFileSync(new URL("niva-mpv.pro", genApp), "-keep class dev.jdtech.mpv.** { *; }\n");
cpSync(new URL("MainActivity.kt", patchDir), new URL("MainActivity.kt", pkgDir));
console.log(
  "kotlin: MainActivity (same-package codegen TauriActivity — official template shape) + NivaBridge + PlayerActivity",
);

// 4. Media3 dependencies.
const gradlePath = new URL("build.gradle.kts", genApp);
let gradle = readFileSync(gradlePath, "utf8");
const media3 = `    // Niva native playback (ExoPlayer — NOT libmpv on Android).
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.media3:media3-ui:1.4.1")
    implementation("dev.jdtech.mpv:libmpv:1.0.0")\n`;
if (!gradle.includes("androidx.media3")) {
  const marker = "dependencies {";
  if (!gradle.includes(marker)) {
    console.error("could not locate the dependencies block in app/build.gradle.kts");
    process.exit(1);
  }
  gradle = gradle.replace(marker, `${marker}\n${media3}`);
  writeFileSync(gradlePath, gradle);
}

// 5. Manifest: register PlayerActivity right before </application>.
const gradleFile = new URL("build.gradle.kts", genApp);
writeFileSync(gradleFile, readFileSync(gradleFile, "utf8").replace(/minSdk\s*=\s*\d+/, "minSdk = 26"));
const manifestPath = new URL("src/main/AndroidManifest.xml", genApp);
let manifest = readFileSync(manifestPath, "utf8");
if (!manifest.includes("PlayerActivity")) {
  const activity = `        <activity
            android:name=".MpvActivity"
            android:configChanges="orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden|uiMode"
            android:exported="false"
            android:theme="@android:style/Theme.Black.NoTitleBar.Fullscreen" />
        <activity
            android:name=".PlayerActivity"
            android:configChanges="orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden|uiMode"
            android:exported="false"
            android:launchMode="singleTop"
            android:theme="@android:style/Theme.Black.NoTitleBar.Fullscreen" />
`;
  if (!manifest.includes("</application>")) {
    console.error("could not locate </application> in AndroidManifest.xml");
    process.exit(1);
  }
  manifest = manifest.replace("</application>", `${activity}    </application>`);
  writeFileSync(manifestPath, manifest);
}

// 6c. Is the `tauri` Gradle module actually present? It is a SYMLINK into
//     the cargo registry that `tauri android init` creates — on a cold CI
//     cache the `tauri` crate is not downloaded yet, the symlink dangles, and
//     a naive writeFileSync into it dies with ENOENT (the exact v15 release
//     failure). Resolve it before deciding anything else.
function tauriModuleExists() {
  const tauriDir = new URL("src-tauri/gen/android/tauri/", mobileRoot);
  try {
    const st = lstatSync(tauriDir); // throws when missing → false
    if (st.isSymbolicLink()) realpathSync(tauriDir); // throws when dangling
    return st.isDirectory() || st.isSymbolicLink();
  } catch {
    return false;
  }
}
const tauriModuleOk = tauriModuleExists();

// 6. AGP 9 deprecation hygiene in gradle.properties (see the header comment).
const propsPath = new URL("gradle.properties", new URL("src-tauri/gen/android/", mobileRoot));
if (existsSync(propsPath)) {
  let props = readFileSync(propsPath, "utf8");
  // 6a. Drop the deprecated failOnMissingFiles override — but ONLY while the
  //     `tauri` Gradle module is confirmed present: recent tauri-cli ships
  //     consumer-rules.pro with it, so fail-on-missing (the AGP 9 default)
  //     is safe. While the module is missing/dangling we must KEEP the
  //     escape hatch or the Gradle build fails on the dangling symlink.
  if (tauriModuleOk) {
    props = props.replace(
      /\n# Our old plugin template had a bug that caused missing `consumer-rules\.pro` files\n# so we have to disable it for now\.\n# See https:\/\/github\.com\/tauri-apps\/tauri\/pull\/15828#issuecomment-\d+\nandroid\.proguard\.failOnMissingFiles=false\n?/g,
      "\n",
    );
    props = props.replace(/^android\.proguard\.failOnMissingFiles=false\n?/gm, "");
  } else if (!/^android\.proguard\.failOnMissingFiles=false$/m.test(props)) {
    props += "\n# gen/android/tauri not resolvable yet (cold cargo cache) — keep AGP 9 tolerant\nandroid.proguard.failOnMissingFiles=false\n";
  }
  // 6b. Annotate the two flags that must stay until Tauri v3.
  props = props.replace(
    /# Keeping Gradle 9 compatible with current plugins\n# TODO: Remove this in v3\n(?=android\.(?:builtInKotlin|newDsl)=false)/,
    "# REQUIRED by the generated toolchain — do NOT remove until Tauri v3\n# migrates the Kotlin modules off org.jetbrains.kotlin.android / the legacy\n# android extension. Removing either one fails the build under AGP 9; keeping\n# them only emits benign AGP deprecation warnings.\n",
  );
  writeFileSync(propsPath, props);
}

// 6d. Defensive consumer-rules.pro — only for modules that REALLY exist.
//     `app/` is a real generated directory, so it is always safe; the `tauri`
//     module is only written when its directory resolves (6c).
for (const rel of tauriModuleOk ? ["tauri/consumer-rules.pro", "app/consumer-rules.pro"] : ["app/consumer-rules.pro"]) {
  const p = new URL(`src-tauri/gen/android/${rel}`, mobileRoot);
  if (!existsSync(p)) {
    mkdirSync(new URL(".", p), { recursive: true });
    writeFileSync(p, "# created by scripts/android-patch.mjs\n");
  }
}
if (!tauriModuleOk) {
  console.warn(
    "gen/android/tauri not resolvable (cold cargo cache) — skipped its consumer-rules.pro and kept android.proguard.failOnMissingFiles=false",
  );
}

// 7. app/build.gradle.kts — AGP 9 DSL migration for the app module. The
//    generated file calls the deprecated `fun Project.android(configure:
//    Action<BaseAppModuleExtension>)` Kotlin accessor (the CI warning quotes
//    this exact file, line 17). Rewriting ONLY the block opener to the
//    type-based `configure<ApplicationExtension> { }` keeps the body intact.
{
  const APP_GRADLE_MARKER = "configure<com.android.build.api.dsl.ApplicationExtension>";
  let appGradle = readFileSync(gradlePath, "utf8");
  if (appGradle.includes(APP_GRADLE_MARKER)) {
    console.log("gradle DSL: app module already on configure<ApplicationExtension> — skip");
  } else {
    const opener = /^[ \t]*android\s*\{[ \t]*$/m;
    const m = opener.exec(appGradle);
    if (!m) {
      console.warn("gradle DSL: no `android {` opener found — leaving the generated file untouched");
    } else {
      const bodyStart = m.index + m[0].length;
      // Brace-walk to the matching close (the generated template keeps no
      // unbalanced braces in strings/comments inside this block).
      let depth = 1;
      let i = bodyStart;
      while (i < appGradle.length && depth > 0) {
        const ch = appGradle[i];
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
        i++;
      }
      const block = appGradle.slice(bodyStart, i);
      if (/kotlinOptions/.test(block)) {
        // Old template shape: `kotlinOptions` lives INSIDE the android block
        // and does not exist on the new interface — keep the legacy accessor
        // (one benign warning) rather than break the build.
        console.warn("gradle DSL: `kotlinOptions` inside android{} (old tauri template) — skipping migration");
      } else {
        const replacement = m[0].replace(/android/, APP_GRADLE_MARKER);
        appGradle =
          "import com.android.build.api.dsl.ApplicationExtension\n" +
          appGradle.slice(0, m.index) +
          replacement +
          appGradle.slice(bodyStart);
        writeFileSync(gradlePath, appGradle);
        console.log("gradle DSL: app module migrated to configure<ApplicationExtension> (AGP 9 new DSL)");
      }
    }
  }
}

console.log(
  "android patch applied: NivaAndroid JS bridge + ExoPlayer PlayerActivity + media3 deps + AGP 9 hygiene + app-module DSL migration",
);
