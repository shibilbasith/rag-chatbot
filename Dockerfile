# One image: builds the React app, then runs FastAPI, which serves both the UI and /api.

# ---- frontend build
FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---- backend
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    # Keep memory low enough for a 512 MB instance (e.g. Render's free tier).
    MALLOC_ARENA_MAX=2 \
    EMBEDDING_THREADS=1 \
    EMBEDDING_BATCH_SIZE=8 \
    RESEARCH_MAX_CONCURRENT=1 \
    DB_POOL_MAX=5 \
    MAX_UPLOAD_MB=10
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install -r requirements.txt
# Bake the embedding model (~65 MB) into the image so cold starts don't download it.
RUN python -c "from fastembed import TextEmbedding; TextEmbedding('BAAI/bge-small-en-v1.5', cache_dir='/app/backend/.cache/fastembed')"
COPY backend/app ./app
COPY --from=web /web/dist /app/frontend/dist

EXPOSE 10000
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-10000} --proxy-headers --forwarded-allow-ips='*'"]
