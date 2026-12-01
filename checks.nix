{
  pkgs,
  isopistekortti,
}:
let
  inherit (pkgs) lib stdenv;
  isLinux = stdenv.hostPlatform.isLinux;
in
{
  # Runs oxlint and the oxfmt check on the frontend with the versions from
  # its package-lock.json. oxlint exits non-zero only on errors, so warnings
  # are reported in the build log without failing.
  frontend-lint = pkgs.buildNpmPackage {
    name = "isopistekortti-frontend-lint";
    src = ./frontend;
    npmDeps = pkgs.importNpmLock {
      npmRoot = ./frontend;
    };
    npmConfigHook = pkgs.importNpmLock.npmConfigHook;

    buildPhase = ''
      runHook preBuild
      npm run lint
      npm run format:check
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      touch "$out"
      runHook postInstall
    '';
  };

  smoke-test = pkgs.runCommand "isopistekortti-smoke-test"
    (
      {
        nativeBuildInputs = [
          pkgs.curl
          pkgs.nodejs
          pkgs.postgresql
        ]
        ++ lib.optionals isLinux [
          pkgs.chromium
        ];
      }
      // lib.optionalAttrs isLinux {
        FONTCONFIG_FILE = pkgs.makeFontsConf {
          fontDirectories = [ pkgs.dejavu_fonts ];
        };
      }
    )
    ''
      set -euo pipefail

      export HOME="$TMPDIR"
      export XDG_CONFIG_HOME="$TMPDIR/.config"
      export XDG_CACHE_HOME="$TMPDIR/.cache"
      export PGDATA="$TMPDIR/pgdata"
      export PGSOCK="$TMPDIR/pgsock"
      mkdir -p "$PGSOCK" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"

      APP_PID=""
      cleanup() {
        local exit_code=$?
        if [ "$exit_code" -ne 0 ]; then
          echo "--- App logs ---"
          cat "$TMPDIR/app.log" 2>/dev/null || true
          echo "--- Postgres logs ---"
          cat "$TMPDIR/postgres.log" 2>/dev/null || true
        fi
        if [ -n "$APP_PID" ]; then
          kill "$APP_PID" 2>/dev/null || true
          wait "$APP_PID" 2>/dev/null || true
        fi
        pg_ctl -D "$PGDATA" -m immediate stop 2>/dev/null || true
        exit "$exit_code"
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
      ${lib.getExe isopistekortti} >"$TMPDIR/app.log" 2>&1 &
      APP_PID=$!

      for _ in $(seq 1 60); do
        if curl -sf http://127.0.0.1:3000/ >/dev/null; then
          break
        fi
        if ! kill -0 "$APP_PID" 2>/dev/null; then
          exit 1
        fi
        sleep 0.5
      done
      curl -sf http://127.0.0.1:3000/ >/dev/null

      # Seed admin user (password: alicepass)
      psql -h "$PGSOCK" -U postgres -d isopistekortti -v ON_ERROR_STOP=1 -c \
        "INSERT INTO users (username, name, \"passwordHash\", is_admin) VALUES ('smokeadmin', 'Smoke Admin', '\$2b\$12\$wkPK9nMa9s4WSS2rKBKPSeBizr2b8HHrnlCLlF/Oq8DGO/5uEzKfy', true);"

      BASE_URL=http://127.0.0.1:3000 \
      ADMIN_USERNAME=smokeadmin \
      ADMIN_PASSWORD=alicepass \
      ${lib.optionalString isLinux ''CHROME_BIN="${lib.getExe pkgs.chromium}" \''}
      node --test \
        ${./tests/smoke/api.test.mjs} \
        ${lib.optionalString isLinux "${./tests/smoke/browser.test.mjs}"}

      touch "$out"
    '';
}
