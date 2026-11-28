#!/usr/bin/env bash
set -euo pipefail

IMAGE="${IMAGE:-isopistekortti:latest}"
POSTGRES_IMAGE="${POSTGRES_IMAGE:-postgres:17-alpine}"
RUN_ID="smoke-$$"
NETWORK_NAME="isopistekortti-${RUN_ID}"
PG_CONTAINER="isopistekortti-pg-${RUN_ID}"
APP_CONTAINER="isopistekortti-app-${RUN_ID}"
APP_PORT="${APP_PORT:-13000}"

cleanup() {
  local exit_code=$?
  if [ "$exit_code" -ne 0 ]; then
    echo "--- App container logs ---"
    docker logs "$APP_CONTAINER" 2>&1 || true
    echo "--- Postgres container logs ---"
    docker logs "$PG_CONTAINER" 2>&1 || true
  fi
  docker rm -f "$APP_CONTAINER" "$PG_CONTAINER" >/dev/null 2>&1 || true
  docker network rm "$NETWORK_NAME" >/dev/null 2>&1 || true
  exit "$exit_code"
}
trap cleanup EXIT

docker network create "$NETWORK_NAME" >/dev/null

docker run -d \
  --name "$PG_CONTAINER" \
  --network "$NETWORK_NAME" \
  -e POSTGRES_USER=smokeuser \
  -e POSTGRES_PASSWORD=smokepass \
  -e POSTGRES_DB=isopistekortti \
  "$POSTGRES_IMAGE" >/dev/null

for _ in $(seq 1 60); do
  if docker exec "$PG_CONTAINER" pg_isready -U smokeuser -d isopistekortti >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
docker exec "$PG_CONTAINER" pg_isready -U smokeuser -d isopistekortti >/dev/null

docker run -d \
  --name "$APP_CONTAINER" \
  --network "$NETWORK_NAME" \
  -p "127.0.0.1:${APP_PORT}:3000" \
  -e NODE_ENV=development \
  -e PORT=3000 \
  -e BIND_ADDRESS=0.0.0.0 \
  -e JWT_SECRET=smoke-test-jwt-secret \
  -e DB_URL="$PG_CONTAINER" \
  -e DB_USER=smokeuser \
  -e DB_PASSWORD=smokepass \
  -e DB_DATABASE=isopistekortti \
  "$IMAGE" >/dev/null

for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:${APP_PORT}/" >/dev/null 2>&1; then
    break
  fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$APP_CONTAINER")" != "true" ]; then
    echo "App container exited unexpectedly"
    exit 1
  fi
  sleep 0.5
done
curl -sf "http://127.0.0.1:${APP_PORT}/" >/dev/null

# Seed admin user (password: alicepass)
docker exec "$PG_CONTAINER" psql -U smokeuser -d isopistekortti -v ON_ERROR_STOP=1 -c \
  "INSERT INTO users (username, name, \"passwordHash\", is_admin) VALUES ('smokeadmin', 'Smoke Admin', '\$2b\$12\$wkPK9nMa9s4WSS2rKBKPSeBizr2b8HHrnlCLlF/Oq8DGO/5uEzKfy', true);"

BASE_URL="http://127.0.0.1:${APP_PORT}" \
ADMIN_USERNAME=smokeadmin \
ADMIN_PASSWORD=alicepass \
node --test tests/smoke/api.test.mjs tests/smoke/browser.test.mjs
