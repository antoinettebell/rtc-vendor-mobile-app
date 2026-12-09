# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# Glide loads manifest-registered GlideModule implementations by reflection.
# Preserve their names and constructors, including future integration modules.
-keep class * implements com.bumptech.glide.module.GlideModule { public <init>(); }

# react-native-config reads these application settings by reflection. Preserve
# their names without exposing the separate native Tap to Pay secret to JS.
-keep class com.ea.rtcvendor.BuildConfig {
    public static java.lang.String API_URL;
    public static java.lang.String API_PREFIX;
    public static java.lang.String APP_ENV;
    public static java.lang.String GOOGLE_MAP_API_KEY;
    public static java.lang.String APPLE_PAY_MERCHANT_ID;
    public static java.lang.String PAYMENT_COUNTRY_CODE;
    public static java.lang.String PAYMENT_CURRENCY_CODE;
    public static java.lang.String GOOGLE_PAY_ENVIRONMENT;
    public static java.lang.String GOOGLE_PAY_GATEWAY;
    public static java.lang.String GOOGLE_PAY_MERCHANT_ID;
    public static java.lang.String CYBERSOURCE_MERCHANT_ID;
    public static java.lang.String EXPO_PUBLIC_TAP_TO_PAY_ENABLED;
    public static java.lang.String EXPO_PUBLIC_TAP_TO_PAY_ENV;
    public static java.lang.String TAP_TO_PAY_ENABLED;
    public static java.lang.String TAP_TO_PAY_ENVIRONMENT;
    public static java.lang.String TAP_TO_PAY_PROVIDER;
    public static java.lang.String TAP_TO_PAY_APPLE_TEAM_ID;
    public static java.lang.String TAP_TO_PAY_SDK_CONFIG_ID;
    public static java.lang.String TAP_TO_PAY_CURRENCY;
}

# Tap to Pay SDKs use native callbacks and serialized transaction models.
-keep class com.cybersource.** { *; }
-keep class net.authorize.** { *; }
# Visa Acceptance Devices / Tap to Pay on Android
-keepattributes Signature
-keepattributes *Annotation*
-dontwarn com.squareup.okhttp.**
-keep class com.squareup.okhttp.* { *; }
-dontwarn okio.**
-keep class io.mpos.** { *; }
-dontwarn io.mpos.**
-keep class com.visa.vac.tc.** { *; }
-keep class com.nimbusds.jose.** { *; }
-keep class org.bouncycastle.** { *; }
-keep class retrofit2.** { *; }
-keep interface retrofit2.** { *; }
-keep class com.visa.auth.** { *; }
-dontwarn com.visa.auth.**
-keep class androidx.** { *; }
-keep class com.visa.SensoryBrandingView
-keep class com.mastercard.sonic.BuildConfig { *; }
