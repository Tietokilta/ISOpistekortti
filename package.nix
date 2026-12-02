{
  lib,
  stdenv,
  fetchPnpmDeps,
  pnpmConfigHook,
  pnpm_12,
  nodejs,
  node-gyp,
  python3,
  makeWrapper,
}:
let
  fs = lib.fileset;
  pnpm = pnpm_12;

  # pnpm checks every workspace package against the lockfile, so each build
  # needs all the manifests.
  workspace = fs.unions [
    ./package.json
    ./pnpm-workspace.yaml
    ./pnpm-lock.yaml
    ./backend/package.json
    ./frontend/package.json
  ];

  # Update the hash whenever pnpm-lock.yaml changes (see README.md).
  # supportedArchitectures pins the native packages fetched to the systems
  # flake.nix builds on, so every machine gets the same hash.
  pnpmDeps = fetchPnpmDeps {
    pname = "isopistekortti";
    inherit pnpm;
    src = fs.toSource {
      root = ./.;
      fileset = workspace;
    };
    prePnpmInstall = ''
      export pnpm_config_force_ignores_platform=false
      cat >> pnpm-workspace.yaml <<EOF
      supportedArchitectures:
        os: [linux, darwin]
        cpu: [x64, arm64]
        libc: [glibc]
      EOF
    '';
    fetcherVersion = 5;
    hash = "sha256-NStmUH4oFRteZz3pZzTo4wOgLQ8O6NhXxEi9vRnvcEQ=";
  };

  frontend = stdenv.mkDerivation {
    pname = "isopistekortti-frontend";
    version = "0.0.0";
    src = fs.toSource {
      root = ./.;
      fileset = fs.union workspace ./frontend;
    };

    inherit pnpmDeps;
    pnpmWorkspaces = [ "frontend" ];
    nativeBuildInputs = [
      nodejs
      pnpm
      pnpmConfigHook
    ];

    buildPhase = ''
      runHook preBuild
      pnpm --filter frontend build
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      cp -r frontend/dist $out
      runHook postInstall
    '';
  };
in
stdenv.mkDerivation {
  pname = "isopistekortti";
  version = "1.0.0";
  src = fs.toSource {
    root = ./.;
    fileset = fs.union workspace ./backend;
  };

  inherit pnpmDeps;
  pnpmWorkspaces = [ "backend" ];
  pnpmInstallFlags = [ "--prod" ];
  nativeBuildInputs = [
    nodejs
    pnpm
    pnpmConfigHook
    node-gyp
    python3
    makeWrapper
  ];

  # bcrypt's install script downloads a prebuilt binary, which the sandbox
  # blocks. build-tmp-* refers to python3 and node-gyp, which would otherwise
  # end up in the image.
  buildPhase = ''
    runHook preBuild
    export npm_config_nodedir=${nodejs}
    export npm_config_build_from_source=true
    pnpm --filter backend rebuild bcrypt
    rm -r node_modules/.pnpm/bcrypt@*/node_modules/bcrypt/build-tmp-*
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib/isopistekortti
    cp -r node_modules backend $out/lib/isopistekortti/

    makeWrapper ${lib.getExe nodejs} $out/bin/isopistekortti \
      --add-flags $out/lib/isopistekortti/backend/index.js \
      --set-default FRONTEND_PATH ${frontend}

    runHook postInstall
  '';

  passthru = { inherit frontend pnpmDeps; };

  meta.mainProgram = "isopistekortti";
}
