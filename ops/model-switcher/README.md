# Model switcher

One endpoint, `http://192.0.2.10:8010/v1`, for llama.cpp profiles that share the
same GPUs. When a request names a model whose server is stopped, the switcher runs
`server.sh stop` for the profile that is running and `server.sh start` for the requested
one, then forwards the request. The first request after a switch waits about 80 seconds
for the model to load; the requests after it go straight through.

- Each profile's own `server.sh` does the work, so its GPU-conflict and ownership checks
  still apply. Profiles not listed in `models.json` are never stopped; if one of them holds
  the GPUs, the request fails with that profile's conflict message instead.
- A reply that is still streaming from one model finishes before that model is stopped.
- Requests are relayed byte for byte. Streaming is unchanged, and when the client
  disconnects (Stop in Text Studio) the upstream connection closes, so llama.cpp stops.
- `GET /v1/models` lists every configured model. `GET /health` reports which one is
  running. Requests that name no model (for example `GET /props`) go to the running one.
- The direct ports (8004, 8005) keep working for anything else that uses them.

## Install on the server

Copy this folder to `~/llm/docker/model-switcher` on the server, then:

```sh
cd ~/llm/docker/model-switcher
docker compose up -d --build
docker compose logs -f
```

It restarts with Docker (`restart: unless-stopped`). It starts no model by itself: the
first request decides which one loads.

## Point Text Studio at it

Point your llama.cpp connection to `http://192.0.2.10:8010/v1` (using your host IP).
Each story keeps its own model; picking another model in the sidebar is all it takes to
switch. In `.env`, set `TEXTSTUDIO_AI_BASE_URL=http://192.0.2.10:8010/v1`.

## Add a model

Add an entry to `models.json` with the profile directory, its port, its container name
(from its `server.sh`), and its context size, add that profile directory to `volumes:` in
`compose.yaml`, then run `docker compose up -d`.

## Remove

```sh
cd ~/llm/docker/model-switcher && docker compose down
```

Then point the Text Studio connections back at ports 8004 and 8005.
