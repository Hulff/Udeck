# Keep youtubedl-android, ffmpeg, Jackson, Commons IO, and Udeck plugin classes intact under R8/ProGuard.
-keep class com.yausername.** { *; }
-keep class com.yausername.youtubedl_android.** { *; }
-keep class com.yausername.ffmpeg.** { *; }
-keep class com.fasterxml.jackson.** { *; }
-keep class org.apache.commons.** { *; }
-keep class org.apache.commons.io.** { *; }
-keep class okhttp3.** { *; }
-keep class okio.** { *; }
-keep class app.udeck.android.plugin.** { *; }

-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

-dontwarn com.fasterxml.jackson.**
-dontwarn org.apache.commons.**
-dontwarn com.yausername.**
