FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
WORKDIR /app

COPY backend/requirements.txt backend/requirements.txt
RUN python -m pip install --no-cache-dir -r backend/requirements.txt

COPY server.py ./
COPY backend/*.py backend/
COPY frontend/ frontend/
COPY config/config.example.json config/

RUN install -d -o 1000 -g 1000 /app/data
USER 1000:1000
EXPOSE 8080
# The server flushes energy history when it receives Ctrl+C.
STOPSIGNAL SIGINT
CMD ["python", "server.py"]
