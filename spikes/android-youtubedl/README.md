# Udeck Android Spike (`udeck-android-spike`)

Minimal standalone Expo Dev Build spike validating:
1. `youtubedl-android` initialization, stable update, and M4A audio download with metadata & cover embedding (`--embed-thumbnail --add-metadata`).
2. Android SAF (`DocumentFile` + `DocumentsContract`) `.trash` move inside granted tree URIs with automatic fallback copy+delete across volumes and step logging.

---

## Prerequisites

- Node.js (v18+)
- Java Development Kit (JDK 17)
- Android Studio with Android SDK & NDK installed and configured (`ANDROID_HOME` environment variable set).

---

## Build & Run Instructions

1. **Navigate to spike directory**:
   ```bash
   cd spikes/android-youtubedl
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

3. **Prebuild Android native project** (applies config plugin modifications for `youtubedl-android`, native libs extraction, and abi filters):
   ```bash
   npx expo prebuild --platform android
   ```

4. **Build and install Debug APK** (make sure an emulator is running or a device is connected via USB debugging):
   ```bash
   ./android/gradlew -p android assembleDebug
   adb install -r android/app/build/outputs/apk/debug/app-debug.apk
   ```

5. **Run Metro Bundler**:
   ```bash
   npm run start
   ```

---

## Manual Verification Checklist

- [ ] Tap **1. Init & Update yt-dlp**: Verifies library initialization and yt-dlp stable release update check.
- [ ] Tap **2. Pick SAF Folder**: Opens system Storage Access Framework picker and grants document tree permissions.
- [ ] Tap **3. Download M4A + Tags**: Executes download request with cover art embedding and metadata tagging, logging execution time and exit code.
- [ ] Tap **4. Move File to .trash**: Creates a test file, verifies SAF `.trash` directory creation, and tests `DocumentsContract.moveDocument` (falling back to stream copy + delete if cross-volume).
