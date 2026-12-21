// Injects the Niva Android native layer into the Tauri-generated Android
// project (clients/mobile/src-tauri/gen/android):
//   1. MainActivity.kt (extends TauriActivity, installs the NivaAndroid JS bridge)
//   2. NivaBridge.kt   (window.NivaAndroid.play / .toast)
//   3. PlayerActivity.kt (Media3/ExoPlayer full-screen playback)
//   4. app/build.gradle.kts += androidx.media3 dependencies
//   5. AndroidManifest.xml += PlayerActivity (black fullscreen, sensor landscape)
//
// `tauri android init` owns the generated project — this script only patches
// it, so the flow is: `tauri android init` → `node scripts/android-patch.mjs`
// → `tauri android build`. Zero dependencies.
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const mobileRoot = fileURLToPath(new URL("../clients/mobile/", import.meta.url));
const patchDir = new URL("android-patch/", mobileRoot);
const genApp = new URL("src-tauri/gen/android/app/", mobileRoot);
const pkgDir = new URL("src/main/java/app/niva/mobile/", genApp);

if (!existsSync(genApp)) {
  console.error(
    "gen/android not found — run `npx @tauri-apps/cli android init` in clients/mobile first.",
  );
  process.exit(1);
}

// 1-3. Kotlin sources (MainActivity must override the tauri-generated one).
cpSync(patchDir, pkgDir, { recursive: true });

// 4. Media3 dependencies.
const gradlePath = new URL("build.gradle.kts", genApp);
let gradle = readFileSync(gradlePath, "utf8");
const media3 = `    // Niva native playback (ExoPlayer — NOT libmpv on Android).
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.media3:media3-ui:1.4.1")\n`;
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
const manifestPath = new URL("src/main/AndroidManifest.xml", genApp);
let manifest = readFileSync(manifestPath, "utf8");
if (!manifest.includes("PlayerActivity")) {
  const activity = `        <activity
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

console.log("android patch applied: NivaAndroid JS bridge + ExoPlayer PlayerActivity + media3 deps");
