FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 MGL_REVIEW_DATA=/data HOME=/tmp
WORKDIR /app
COPY requirements-runtime.txt .
RUN pip install --no-cache-dir -r requirements-runtime.txt && groupadd --gid 10001 review && useradd --uid 10001 --gid 10001 --no-create-home review && mkdir -p /data && chown 10001:10001 /data
COPY engine/ ./engine/
COPY review/ ./review/
COPY web/ ./web/
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD python -c "import os,urllib.request,urllib.parse; host=urllib.parse.urlsplit(os.getenv('MGL_REVIEW_ORIGIN','')).netloc or '127.0.0.1:8080'; urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8080/healthz',headers={'Host':host}),timeout=2)"
# Publish only to host loopback. One process: WebSocket presence and resource budgets are process-local.
CMD ["python","-m","uvicorn","review.app:factory","--factory","--host","0.0.0.0","--port","8080","--workers","1","--ws-max-size","4096","--no-proxy-headers","--no-access-log"]
