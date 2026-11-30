FROM python:3.12-alpine AS builder

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/

ENV UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1

WORKDIR /app

COPY pyproject.toml uv.lock ./

RUN uv sync --frozen --no-install-project --no-dev

COPY src/ ./src/
COPY README.md LICENSE ./

RUN uv sync --frozen --no-dev --no-editable


FROM python:3.12-alpine

# Defaults, overridable with `-e`, `--env-file .env` or docker compose.
# ROUTER_PASSWORD is required: it is declared empty on purpose (no secret in the
# image) and the app refuses to start until it is provided at runtime.
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    ROUTER_HOST=192.168.1.1 \
    ROUTER_USERNAME=admin \
    ROUTER_PASSWORD= \
    ROUTER_ENCRYPTION=SHA512 \
    WEB_PORT=3456 \
    HISTORY_FILE=/app/data/history.json \
    POLL_INTERVAL_SECONDS=60

WORKDIR /app

COPY --from=builder /app/.venv /app/.venv
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN apk add --no-cache su-exec \
    && addgroup -S -g 1000 app \
    && adduser -S -D -H -u 1000 -G app app \
    && mkdir -p /app/data

VOLUME /app/data

EXPOSE 3456

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import os,urllib.request,sys; \
url=f'http://127.0.0.1:{os.environ.get(\"WEB_PORT\",\"3456\")}/'; \
sys.exit(0 if urllib.request.urlopen(url, timeout=3).status==200 else 1)" || exit 1

# Starts as root only to fix the ownership of the mounted data directory,
# then drops privileges to the fixed app user before launching the app.
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["sagemcom-watcher"]
