#!/usr/bin/env bash
set -eo pipefail
mode="${1:-false}"
case "$mode" in
  warm)
    warm=true
    signed=false
    out=""
    ;;
  true|false)
    warm=false
    signed="$mode"
    out="${2:-dist/typo.apk}"
    ;;
  *)
    echo "usage: $0 <warm|true|false> [out]" >&2
    exit 1
    ;;
esac
JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v java)")")")"
export JAVA_HOME
sdk="$PWD/.cache/android-sdk"
if [ ! -x "$sdk/cmdline-tools/latest/bin/sdkmanager" ]; then
  rm -rf "$sdk"
  mkdir -p "$sdk/cmdline-tools"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  curl -fsSL -o "$work/cmdline-tools.zip" \
    https://dl.google.com/android/repository/commandlinetools-linux-16111833_latest.zip
  unzip -q "$work/cmdline-tools.zip" -d "$sdk/cmdline-tools"
  mv "$sdk/cmdline-tools/cmdline-tools" "$sdk/cmdline-tools/latest"
  set +o pipefail
  yes | "$sdk/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$sdk" --licenses >/dev/null
  yes | "$sdk/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$sdk" \
    "platform-tools" \
    "platforms;android-37.0" \
    "build-tools;37.0.0" \
    "cmake;3.22.1" \
    "ndk;28.2.13676358" >/dev/null
  set -o pipefail
  rm -rf "$work"
  trap - EXIT
fi
mkdir -p .release
printf '%s\n' "$sdk" > .release/android-sdk
ANDROID_HOME="$sdk"
export ANDROID_HOME
ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_SDK_ROOT
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/build-tools/37.0.0:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
EXPO_PUBLIC_TYPO_COMMIT="$(git rev-parse HEAD)"
export EXPO_PUBLIC_TYPO_COMMIT
GRADLE_USER_HOME="$PWD/.cache/gradle"
export GRADLE_USER_HOME
BUN_INSTALL_CACHE_DIR="$PWD/.cache/bun"
export BUN_INSTALL_CACHE_DIR
mkdir -p "$GRADLE_USER_HOME/init.d"
cp .tangled/gradle/maven-central-mirror.gradle "$GRADLE_USER_HOME/init.d/"
bun install --frozen-lockfile
if [ "$warm" != "true" ]; then
  bun run build:web
fi
bunx expo prebuild -p android --no-install
sed -i '/^org\.gradle\.jvmargs=/d' android/gradle.properties
cat >> android/gradle.properties <<'EOF'

# Keep Gradle and native compilation within the 4 GiB release VM.
org.gradle.jvmargs=-Xmx1280m -Dfile.encoding=UTF-8
EOF
export CMAKE_BUILD_PARALLEL_LEVEL=1
if [ "$warm" = "true" ]; then
  (cd android && ./gradlew help --no-daemon --parallel --max-workers=3 -Pandroid.aapt2FromMavenOverride="$ANDROID_HOME/build-tools/37.0.0/aapt2")
  exit 0
fi
if [ "$signed" = "true" ]; then
  : "${KEYSTORE_PASSWORD:?KEYSTORE_PASSWORD secret is missing}"
  : "${KEY_ALIAS:?KEY_ALIAS secret is missing}"
  b64=""
  found_chunks=0
  for n in $(env | sed -n 's/^KEYSTORE_BASE64_\([0-9][0-9]*\)=.*/\1/p' | sort -n); do
    var="KEYSTORE_BASE64_$n"
    b64="$b64${!var}"
    found_chunks=1
  done
  if [ "$found_chunks" -ne 1 ] && [ -n "${KEYSTORE_BASE64:-}" ]; then
    b64="$KEYSTORE_BASE64"
  fi
  [ -n "$b64" ] || { echo "KEYSTORE_BASE64 secret is missing" >&2; exit 1; }
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  printf '%s' "$b64" | base64 -d > "$work/release.keystore"
  sed -i '/signingConfig signingConfigs.debug/d' android/app/build.gradle
  (cd android && ./gradlew assembleRelease --build-cache -PreactNativeArchitectures=arm64-v8a --console=plain --no-daemon --parallel --max-workers=3 -Pandroid.aapt2FromMavenOverride="$ANDROID_HOME/build-tools/37.0.0/aapt2")
  mkdir -p "$(dirname "$out")"
  build_tools="$ANDROID_HOME/build-tools/37.0.0"
  "$build_tools/apksigner" sign \
    --ks "$work/release.keystore" \
    --ks-key-alias "$KEY_ALIAS" \
    --ks-pass env:KEYSTORE_PASSWORD \
    --key-pass env:KEYSTORE_PASSWORD \
    --out "$out" \
    android/app/build/outputs/apk/release/app-release-unsigned.apk
  "$build_tools/apksigner" verify --print-certs "$out" | head -2
else
  (cd android && ./gradlew assembleRelease --build-cache -PreactNativeArchitectures=arm64-v8a,x86_64 --console=plain --no-daemon --parallel --max-workers=3 -Pandroid.aapt2FromMavenOverride="$ANDROID_HOME/build-tools/37.0.0/aapt2")
  mkdir -p "$(dirname "$out")"
  cp android/app/build/outputs/apk/release/app-release.apk "$out"
fi
ls -lh "$out"
