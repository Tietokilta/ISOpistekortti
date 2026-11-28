{
  buildNpmPackage,
  importNpmLock,
  node-pre-gyp,
}:
let
  frontend = buildNpmPackage {
    name = "isopistekortti-frontend";
    src = ./frontend;
    npmDeps = importNpmLock {
      npmRoot = ./frontend;
    };
    npmConfigHook = importNpmLock.npmConfigHook;

    installPhase = ''
      runHook preInstall

      cp -r dist/ $out/

      runHook postInstall
    '';
  };
in
buildNpmPackage {
  name = "isopistekortti";
  src = ./backend;
  npmDeps = importNpmLock {
    npmRoot = ./backend;
  };
  npmConfigHook = importNpmLock.npmConfigHook;
  dontNpmBuild = true;

  nativeBuildInputs = [
    node-pre-gyp
  ];

  makeWrapperArgs = [
    "--set-default FRONTEND_PATH ${frontend}"
  ];

  postInstall = ''
    mv $out/bin/backend $out/bin/isopistekortti
  '';

  meta.mainProgram = "isopistekortti";
}
