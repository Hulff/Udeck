const {
  withAndroidManifest,
  withAppBuildGradle,
  withProjectBuildGradle,
} = require('@expo/config-plugins');

function withYoutubedlAndroid(config) {
  // 1. Set android:extractNativeLibs="true" in AndroidManifest.xml
  config = withAndroidManifest(config, (config) => {
    const mainApplication =
      config.modResults.manifest.application?.[0];
    if (mainApplication) {
      mainApplication.$['android:extractNativeLibs'] = 'true';
    }
    return config;
  });

  // 2. Ensure mavenCentral() in project repositories
  config = withProjectBuildGradle(config, (config) => {
    if (!config.modResults.contents.includes('mavenCentral()')) {
      config.modResults.contents = config.modResults.contents.replace(
        /allprojects\s*\{\s*repositories\s*\{/,
        'allprojects {\n    repositories {\n        mavenCentral()'
      );
    }
    return config;
  });

  // 3. Add gradle dependencies and ndk abiFilters to app/build.gradle
  config = withAppBuildGradle(config, (config) => {
    let contents = config.modResults.contents;

    // Add dependencies
    const targetDep = 'dependencies {';
    const newDeps = `dependencies {
    implementation("io.github.junkfood02.youtubedl-android:library:0.18.1")
    implementation("io.github.junkfood02.youtubedl-android:ffmpeg:0.18.1")
    implementation("androidx.documentfile:documentfile:1.0.1")`;

    if (!contents.includes('youtubedl-android:library')) {
      contents = contents.replace(targetDep, newDeps);
    }

    // Add ndk abiFilters inside defaultConfig if not present
    if (!contents.includes('abiFilters')) {
      const targetDefaultConfig = 'defaultConfig {';
      const newDefaultConfig = `defaultConfig {
        ndk {
            abiFilters "armeabi-v7a", "arm64-v8a", "x86_64"
        }`;
      contents = contents.replace(targetDefaultConfig, newDefaultConfig);
    }

    config.modResults.contents = contents;
    return config;
  });

  return config;
}

module.exports = withYoutubedlAndroid;
