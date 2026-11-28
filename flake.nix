{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    {
      self,
      nixpkgs,
      ...
    }@inputs:
    let
      lib = nixpkgs.lib;
      forAllSystems = lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          default = self.packages.${system}.isopistekortti;
          isopistekortti = pkgs.callPackage ./package.nix { };
          docker = pkgs.dockerTools.buildLayeredImage {
            name = "isopistekortti";
            tag = "latest";

            config = {
              Cmd = [ "${lib.getExe self.packages.${system}.isopistekortti}" ];
              Env = [
                "PGSSLROOTCERT=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
              ];
            };
          };
        }
      );

      devShell = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        pkgs.mkShellNoCC {
          packages = with pkgs; [
            nodejs
          ];
        }
      );

      checks = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          app = self.packages.${system}.isopistekortti;
        in
        {
          smoke-test = pkgs.runCommand "isopistekortti-smoke-test"
            {
              nativeBuildInputs = [
                pkgs.curl
                pkgs.nodejs
                pkgs.postgresql
              ];
            }
            ''
              set -euo pipefail

              export PGDATA="$TMPDIR/pgdata"
              export PGSOCK="$TMPDIR/pgsock"
              mkdir -p "$PGSOCK"

              APP_PID=""
              cleanup() {
                if [ -n "$APP_PID" ]; then
                  kill "$APP_PID" 2>/dev/null || true
                  wait "$APP_PID" 2>/dev/null || true
                fi
                pg_ctl -D "$PGDATA" -m immediate stop 2>/dev/null || true
              }
              trap cleanup EXIT

              initdb -D "$PGDATA" --auth=trust --no-locale --encoding=UTF8 -U postgres
              pg_ctl -D "$PGDATA" -l "$TMPDIR/postgres.log" \
                -o "-k $PGSOCK -h 127.0.0.1 -p 5432" start

              psql -h "$PGSOCK" -U postgres -v ON_ERROR_STOP=1 \
                -c "CREATE USER smokeuser WITH PASSWORD 'smokepass';" \
                -c "CREATE DATABASE isopistekortti OWNER smokeuser;"

              NODE_ENV=development \
              PORT=3000 \
              BIND_ADDRESS=127.0.0.1 \
              JWT_SECRET=smoke-test-jwt-secret \
              DB_URL=127.0.0.1 \
              DB_USER=smokeuser \
              DB_PASSWORD=smokepass \
              DB_DATABASE=isopistekortti \
              ${lib.getExe app} >"$TMPDIR/app.log" 2>&1 &
              APP_PID=$!

              for _ in $(seq 1 60); do
                if curl -sf http://127.0.0.1:3000/ >/dev/null; then
                  break
                fi
                if ! kill -0 "$APP_PID" 2>/dev/null; then
                  cat "$TMPDIR/app.log"
                  exit 1
                fi
                sleep 0.5
              done
              curl -sf http://127.0.0.1:3000/ >/dev/null

              psql -h "$PGSOCK" -U postgres -d isopistekortti -v ON_ERROR_STOP=1 -c \
                "INSERT INTO users (username, name, \"passwordHash\", is_admin) VALUES ('smokeadmin', 'Smoke Admin', '\$2b\$12\$wkPK9nMa9s4WSS2rKBKPSeBizr2b8HHrnlCLlF/Oq8DGO/5uEzKfy', true);"

              BASE_URL=http://127.0.0.1:3000 \
              ADMIN_USERNAME=smokeadmin \
              ADMIN_PASSWORD=alicepass \
              node --test ${./tests/smoke/api.test.mjs}

              touch "$out"
            '';
        }
      );
    };

}
