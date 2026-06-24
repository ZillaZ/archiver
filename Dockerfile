FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl \
    nodejs npm \
    python3 python3-venv \
    ffmpeg \
    wireguard-tools openresolv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install && rm -rf ~/.npm

RUN python3 -m venv .venv && \
    .venv/bin/pip install --no-cache-dir gallery-dl 'requests[socks]'

COPY . .

EXPOSE 4334
ENTRYPOINT ["bash", "./entrypoint.sh"]