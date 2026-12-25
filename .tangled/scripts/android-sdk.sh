#!/usr/bin/env bash
set -eo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
rev="$(jq -r '.nodes.nixpkgs.locked.rev' "$root/flake.lock")"
[ -n "$rev" ] && [ "$rev" != "null" ] || { echo "flake.lock has no nixpkgs revision" >&2; exit 1; }
export NIXPKGS_ALLOW_UNFREE=1
export NIXPKGS_ACCEPT_ANDROID_SDK_LICENSE=1
nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths --impure --expr "
let
  flake = builtins.getFlake \"github:NixOS/nixpkgs/$rev\";
  pkgs = flake.legacyPackages.x86_64-linux;
  sdk = pkgs.androidenv.composeAndroidPackages {
    platformVersions = [ \"35\" \"36\" \"37\" ];
    buildToolsVersions = [ \"35.0.0\" \"36.0.0\" \"37.0.0\" ];
    cmakeVersions = [ \"3.22.1\" ];
    includeNDK = true;
    ndkVersion = \"28.2.13676358\";
    includeEmulator = false;
    includeSystemImages = false;
  };
in sdk.androidsdk
"
