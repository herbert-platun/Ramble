FROM python:3.13-slim
WORKDIR /app
COPY auslosung ./auslosung
RUN useradd -r -u 10001 ramble && mkdir /data && chown ramble /data
USER ramble
VOLUME /data
EXPOSE 8000
# --url kommt aus der Umgebung (RAMBLE_URL), damit der QR-Code die öffentliche Adresse trägt
CMD ["sh", "-c", "exec python -m auslosung --host 0.0.0.0 --port 8000 --db /data/auslosung.db --proxy --backup-dir /data/backups --url \"$RAMBLE_URL\""]
