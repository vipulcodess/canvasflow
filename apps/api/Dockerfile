FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /srv/canvasflow

COPY packages/schemas/python /srv/canvasflow/packages/schemas/python
COPY apps/api/pyproject.toml /srv/canvasflow/apps/api/pyproject.toml
COPY apps/api/app /srv/canvasflow/apps/api/app
COPY apps/api/migrations /srv/canvasflow/apps/api/migrations

WORKDIR /srv/canvasflow/apps/api
RUN pip install --upgrade pip && pip install --no-cache-dir .

ENV PYTHONPATH="/srv/canvasflow/apps/api:/srv/canvasflow/packages/schemas/python" \
    PORT=8000

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\", \"8000\")}/health').read()"

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
