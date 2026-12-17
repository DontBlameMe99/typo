{
  description = "Typo Android development environment";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = {
    nixpkgs,
    flake-utils,
    ...
  }:
    flake-utils.lib.eachSystem ["x86_64-linux"] (system: let
      pkgs = import nixpkgs {inherit system;};

      inherit (pkgs) bun;
      node = pkgs.nodejs_24;
      dependencies = pkgs.stdenvNoCC.mkDerivation {
        name = "typo-dependencies";
        src = pkgs.lib.fileset.toSource {
          root = ./.;
          fileset = pkgs.lib.fileset.unions [./package.json ./bun.lock];
        };
        nativeBuildInputs = [bun pkgs.cacert];
        dontConfigure = true;
        dontBuild = true;
        dontFixup = true;
        installPhase = ''
          export HOME=$(mktemp -d)
          bun install --frozen-lockfile --ignore-scripts
          mkdir -p $out
          cp -r node_modules $out/
        '';
        outputHashMode = "recursive";
        outputHashAlgo = "sha256";
        outputHash = "sha256-HSC/Rh+CDjkfCArXqXalOsX2TWICIWPihCmIGdbq058=";
      };
      check = name: command:
        pkgs.runCommand name {nativeBuildInputs = [bun node pkgs.binaryen];} ''
          cp -r ${pkgs.lib.cleanSource ./.} source
          chmod -R u+w source
          cd source
          ln -s ${dependencies}/node_modules node_modules
          ${command}
          touch $out
        '';
    in {
      formatter = pkgs.alejandra;

      checks = {
        web = check "typo-web" "bun run build:web";
        typecheck = check "typo-typecheck" "bun node_modules/typescript/bin/tsc --noEmit";
        test = check "typo-test" "bun test";
      };

      devShells.default = pkgs.mkShell {
        packages = [
          bun
          node
          pkgs.typescript
          pkgs.biome
          pkgs.jdk21
          pkgs.binaryen
          pkgs.apksigner
          pkgs.python3Packages.fonttools
        ];

        NODE_ENV = "development";
        JAVA_HOME = pkgs.jdk21.home;

        shellHook = ''
          export ANDROID_HOME="''${ANDROID_HOME:-$HOME/Android/Sdk}"
          export ANDROID_SDK_ROOT="$ANDROID_HOME"
          export PATH="$ANDROID_HOME/platform-tools:$PATH"
        '';
      };

      apps.default = {
        type = "app";
        meta.description = "Start the Typo Expo development server";
        program = "${pkgs.writeShellScriptBin "app" ''
          exec ${pkgs.bun}/bin/bun run dev "$@"
        ''}/bin/app";
      };
    });
}
