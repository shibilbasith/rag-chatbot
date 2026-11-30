#!/usr/bin/env bash
# Start Postgres (Docker), the FastAPI backend (:8010) and the Vite frontend (:5173).
set -euo pipefail
cd "$(dirname "$0")"
docker compose up -d
(cd backend && .venv/bin/uvicorn app.main:app --port 8010 --reload) &
API_PID=$!
trap 'kill $API_PID 2>/dev/null' EXIT
cd frontend && npm run dev
