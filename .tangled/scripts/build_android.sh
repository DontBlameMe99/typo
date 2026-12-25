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
    https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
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
  ld="$(gcc -print-file-name=ld-linux-x86-64.so.2)"
  libc_lib="$(dirname "$(gcc -print-file-name=libc.so.6)")"
  gcc_lib="$(dirname "$(gcc -print-file-name=libgcc_s.so.1)")"
  zlib_lib=""
  for candidate in /nix/store/*-zlib-*/lib/libz.so.1; do
    if [ -e "$candidate" ]; then
      zlib_lib="$(dirname "$candidate")"
      break
    fi
  done
  [ -n "$zlib_lib" ] || { echo "zlib not found" >&2; exit 1; }
  rpath="\$ORIGIN:\$ORIGIN/../lib:\$ORIGIN/../lib64:$libc_lib:$gcc_lib:$zlib_lib"
  find \
    "$sdk/cmake/3.22.1/bin" \
    "$sdk/build-tools/37.0.0" \
    "$sdk/platform-tools" \
    "$sdk/cmdline-tools/latest/bin" \
    "$sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin" \
    "$sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/lib" \
    -maxdepth 1 -type f -print0 | while IFS= read -r -d '' bin; do
    if file "$bin" | grep -q 'ELF'; then
      patchelf --set-rpath "$rpath" "$bin" 2>/dev/null || true
      if patchelf --print-interpreter "$bin" >/dev/null 2>&1; then
        patchelf --set-interpreter "$ld" "$bin"
      fi
    fi
  done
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
  bash "$build_tools/apksigner" sign \
    --ks "$work/release.keystore" \
    --ks-key-alias "$KEY_ALIAS" \
    --ks-pass env:KEYSTORE_PASSWORD \
    --key-pass env:KEYSTORE_PASSWORD \
    --out "$out" \
    android/app/build/outputs/apk/release/app-release-unsigned.apk
  bash "$build_tools/apksigner" verify --print-certs "$out" | head -2
else
  (cd android && ./gradlew assembleRelease --build-cache -PreactNativeArchitectures=arm64-v8a,x86_64 --console=plain --no-daemon --parallel --max-workers=3 -Pandroid.aapt2FromMavenOverride="$ANDROID_HOME/build-tools/37.0.0/aapt2")
  mkdir -p "$(dirname "$out")"
  cp android/app/build/outputs/apk/release/app-release.apk "$out"
fi
ls -lh "$out"
