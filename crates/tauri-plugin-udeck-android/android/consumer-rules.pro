# Keep youtubedl-android, ffmpeg, Media3, Tauri JNI/plugin, Jackson, Commons IO, and Udeck plugin classes intact under R8/ProGuard.
-keep class com.yausername.** { *; }
-keep class com.yausername.youtubedl_android.** { *; }
-keep class com.yausername.ffmpeg.** { *; }
-keep class androidx.media3.** { *; }
-keep interface androidx.media3.** { *; }
-keep class com.fasterxml.jackson.** { *; }
-keep class org.apache.commons.** { *; }
-keep class org.apache.commons.io.** { *; }
-keep class okhttp3.** { *; }
-keep class okio.** { *; }

# Keep Tauri plugin bridge, annotations, and JNI callbacks.
-keep class app.tauri.** { *; }
-keep @app.tauri.annotation.TauriPlugin class * { *; }
-keepclassmembers class * {
    @app.tauri.annotation.Command *;
    @app.tauri.annotation.ActivityCallback *;
    @app.tauri.annotation.PermissionCallback *;
    native <methods>;
}

-keep class app.udeck.android.plugin.** { *; }

-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

-dontwarn com.fasterxml.jackson.**
-dontwarn org.apache.commons.**
-dontwarn com.yausername.**
-dontwarn androidx.media3.**
