import java.util.Properties

plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }

// The release key lives outside the repository. Without this file the release APK is unsigned.
val releaseKey = File(System.getProperty("user.home"), ".chungus/release.properties")
    .takeIf { it.isFile }?.let { file -> Properties().apply { file.reader().use { load(it) } } }

android {
    namespace = "app.chungushub.android"
    compileSdk = 36
    defaultConfig {
        applicationId = "app.chungushub.android"
        minSdk = 26
        targetSdk = 36
        versionCode = 21
        versionName = "1.0.0"
        buildConfigField("boolean", "LOCAL_SERVER", "false")
    }
    buildFeatures { buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    signingConfigs {
        releaseKey?.let { key ->
            create("release") {
                storeFile = File(key.getProperty("storeFile"))
                storePassword = key.getProperty("password")
                keyAlias = "chungus"
                keyPassword = key.getProperty("password")
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
        // Prototype that carries the server inside the APK. Run scripts/android-local.ts first.
        create("local") {
            initWith(getByName("debug"))
            applicationIdSuffix = ".local"
            versionNameSuffix = "-local"
            matchingFallbacks += "debug"
            buildConfigField("boolean", "LOCAL_SERVER", "true")
        }
    }
}

androidComponents {
    // Bun must be extracted to disk to be executed.
    onVariants(selector().withBuildType("local")) { it.packaging.jniLibs.useLegacyPackaging.set(true) }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.fragment:fragment-ktx:1.8.5")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.14.0")
    testImplementation("junit:junit:4.13.2")
}
