#!/usr/bin/env bash
set -eo pipefail
signed="${1:-false}"
out="${2:-dist/typo.apk}"
case "$signed" in true|false) ;; *) echo "signed must be true or false" >&2; exit 1 ;; esac
export NIXPKGS_ALLOW_UNFREE=1
export NIXPKGS_ACCEPT_ANDROID_SDK_LICENSE=1
sdk="$(nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths --impure --expr '
let
  flake = builtins.getFlake "nixpkgs";
  pkgs = flake.legacyPackages.x86_64-linux;
  sdk = pkgs.androidenv.composeAndroidPackages {
    platformVersions = [ "35" "36" "37" ];
    buildToolsVersions = [ "35.0.0" "36.0.0" "37.0.0" ];
    cmakeVersions = [ "3.22.1" ];
    includeNDK = true;
    ndkVersion = "28.2.13676358";
    includeEmulator = false;
    includeSystemImages = false;
  };
in sdk.androidsdk
')"
mkdir -p .release
printf '%s\n' "$sdk" > .release/android-sdk
ANDROID_HOME="$sdk/libexec/android-sdk"
export ANDROID_HOME
ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_SDK_ROOT
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/build-tools/37.0.0:$ANDROID_HOME/cmdline-tools/24.0/bin:$PATH"
JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v java)")")")"
export JAVA_HOME
EXPO_PUBLIC_TYPO_COMMIT="$(git rev-parse HEAD)"
export EXPO_PUBLIC_TYPO_COMMIT
GRADLE_USER_HOME="$PWD/.cache/gradle"
export GRADLE_USER_HOME
BUN_INSTALL_CACHE_DIR="$PWD/.cache/bun"
export BUN_INSTALL_CACHE_DIR
mkdir -p "$GRADLE_USER_HOME/init.d"
cp .tangled/gradle/maven-central-mirror.gradle "$GRADLE_USER_HOME/init.d/"
bun install --frozen-lockfile
bun run build:web
bunx expo prebuild -p android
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
  (cd android && ./gradlew assembleRelease --build-cache -PreactNativeArchitectures=arm64-v8a --console=plain --no-daemon --parallel -Pandroid.aapt2FromMavenOverride="$ANDROID_HOME/build-tools/37.0.0/aapt2")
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
  (cd android && ./gradlew assembleRelease --build-cache -PreactNativeArchitectures=arm64-v8a,x86_64 --console=plain --no-daemon --parallel -Pandroid.aapt2FromMavenOverride="$ANDROID_HOME/build-tools/37.0.0/aapt2")
  mkdir -p "$(dirname "$out")"
  cp android/app/build/outputs/apk/release/app-release.apk "$out"
fi
ls -lh "$out"
