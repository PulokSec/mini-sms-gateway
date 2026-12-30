# Build context is the repo root (so the load script ships in the same image).
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /srv/backend
COPY backend/requirements.txt .
RUN pip install -r requirements.txt
COPY backend/ /srv/backend/
COPY scripts/ /srv/scripts/
# PORT is set by hosts like Render; MIGRATE_ON_START=1 runs migrations first (no separate job).
CMD ["sh", "-c", "if [ \"$MIGRATE_ON_START\" = 1 ]; then python -m app.migrate; fi; exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
