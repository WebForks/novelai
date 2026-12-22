# Runtime only: the switcher code, its config, and the host's docker CLI are bind-mounted.
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends iproute2 && rm -rf /var/lib/apt/lists/*
