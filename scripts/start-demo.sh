#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
build_directory="$project_root/build/catalog-service"

cmake -S "$project_root/backend/catalog-service" -B "$build_directory"
cmake --build "$build_directory" --config Release

"$build_directory/catalog-service" &
catalog_pid=$!
node "$project_root/backend/order-service/server.js" &
orders_pid=$!
node "$project_root/frontend/serve.js" &
frontend_pid=$!

stop_services() {
  kill "$catalog_pid" "$orders_pid" "$frontend_pid" 2>/dev/null || true
}

trap stop_services EXIT INT TERM
printf '%s\n' 'TechMarket web: http://localhost:5173/web/'
wait "$frontend_pid"
