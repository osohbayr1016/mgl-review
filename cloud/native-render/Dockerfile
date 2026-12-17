FROM python:3.12-slim-bookworm@sha256:1475c4f5b6bcb7d35e57661d6f5d7429ec4041275633c15f2b49350ac898276d
WORKDIR /app
COPY cloud/native-render/requirements.txt .
RUN pip install --no-cache-dir --only-binary=:all: -r requirements.txt
COPY engine/region.py engine/region.py
COPY engine/sheet_names.py engine/sheet_names.py
COPY cloud/native-render/server.py server.py
ENV RENDER_HOST=0.0.0.0 PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
EXPOSE 8080
CMD ["python", "-m", "server"]
