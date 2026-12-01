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

  # The workspace manifests and lockfile. pnpm checks every workspace package
  # against the lockfile, so each build needs all of them.
  workspace = fs.unions [
    ./package.json
    ./pnpm-workspace.yaml
    ./pnpm-lock.yaml
    ./backend/package.json
    ./frontend/package.json
  ];

  # The dependencies of the whole workspace from pnpm-lock.yaml, shared by
  # the backend, the frontend and the frontend-lint check. Update the hash
  # whenever pnpm-lock.yaml changes; see "Updating the pnpm dependency hash"
  # in README.md.
  #
  # By default the fetcher downloads the native packages of every platform,
  # such as the oxlint, oxfmt, esbuild and rollup builds for Windows, FreeBSD,
  # Android and musl. pnpm then only fetches those for the systems flake.nix
  # builds on, the same set on every machine, so there is one hash.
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
  # cannot do, so build it from source against this nodejs's headers. The
  # built module is copied to lib/binding; the build directory is removed
  # because it refers to python3 and node-gyp, which would end up in the image.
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
