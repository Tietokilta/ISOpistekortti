# The frontend's npm dependencies from frontend/package-lock.json, shared by
# the frontend build in package.nix and the frontend-lint check.
#
# Optional packages built for another platform, such as the native bindings
# of oxlint, oxfmt, esbuild and rollup, are not fetched. Their lock entries
# keep the locked URL and integrity, and npm skips them offline because their
# os, cpu or libc does not match, as it does on any other machine.
{
  lib,
  stdenv,
  importNpmLock,
}:
let
  npmRoot = ./frontend;
  host = stdenv.hostPlatform;

  # npm's os/cpu/libc fields list allowed values, or "!value" to exclude one.
  matches =
    value: allowed:
    let
      excluded = map (lib.removePrefix "!") (lib.filter (lib.hasPrefix "!") allowed);
      included = lib.filter (a: !lib.hasPrefix "!" a) allowed;
    in
    !(lib.elem value excluded) && (included == [ ] || lib.elem value included);

  forHost =
    module:
    matches host.node.platform (module.os or [ ])
    && matches host.node.arch (module.cpu or [ ])
    && (!host.isLinux || matches host.libc (module.libc or [ ]));

  packageLock = lib.importJSON (npmRoot + "/package-lock.json");
in
importNpmLock {
  inherit npmRoot packageLock;
  packageSourceOverrides = lib.mapAttrs (_: _: null) (
    lib.filterAttrs (_: module: (module.optional or false) && !forHost module) packageLock.packages
  );
}
