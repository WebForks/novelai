#!/usr/bin/env python3
"""One OpenAI-compatible endpoint for llama.cpp profiles that share the same GPUs.

A request that names a model whose server is stopped stops the running profile and
starts the requested one with each profile's own server.sh, then forwards the request.
Requests are relayed byte for byte, so streaming works unchanged and a client that
disconnects (Stop in the app) closes the upstream connection, which stops llama.cpp.
"""
import json
import os
import re
import select
import signal
import socket
import socketserver
import subprocess
import threading
import time
import urllib.request
from urllib.parse import parse_qs, urlsplit

with open(os.environ.get("SWITCHER_CONFIG", "models.json")) as config_file:
    MODELS = json.load(config_file)["models"]
HOST = os.environ.get("SWITCHER_HOST", "0.0.0.0")
PORT = int(os.environ.get("SWITCHER_PORT", "8010"))
MAX_HEADER = 64 * 1024
MAX_BODY = 64 * 1024 * 1024
HOP_BY_HOP = {"connection", "keep-alive", "proxy-connection", "te", "trailer", "upgrade", "host", "expect"}

switch_lock = threading.Lock()
streams = threading.Condition()
in_flight = {model_id: 0 for model_id in MODELS}
current_active = None
switching_to = None


class BodyTooLargeError(ValueError):
    pass


def log(message):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), message, flush=True)


def healthy(model_id):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{MODELS[model_id]['port']}/health", timeout=3) as response:
            return response.status == 200
    except Exception:
        return False


def container_running(model_id):
    result = subprocess.run(["docker", "inspect", "-f", "{{.State.Running}}", MODELS[model_id]["container"]], capture_output=True, text=True)
    return result.returncode == 0 and result.stdout.strip() == "true"


def active_model():
    return next((model_id for model_id in MODELS if healthy(model_id)), None)


def server_sh(model_id, command):
    log(f"{model_id}: server.sh {command}")
    result = subprocess.run(["sh", os.path.join(MODELS[model_id]["dir"], "server.sh"), command], capture_output=True, text=True, timeout=2400)
    lines = (result.stdout + result.stderr).strip().splitlines()
    for line in lines[-20:]:
        log(f"  {line}")
    if result.returncode != 0:
        raise RuntimeError(lines[-1] if lines else f"server.sh {command} failed for {model_id}")


def acquire_model(model_id):
    global current_active, switching_to
    while True:
        with streams:
            if switching_to is None and current_active == model_id:
                in_flight[model_id] += 1
                reserved = True
            else:
                reserved = False
        if reserved:
            if healthy(model_id):
                return
            with streams:
                in_flight[model_id] -= 1
                if current_active == model_id:
                    current_active = None
                streams.notify_all()
        with switch_lock:
            if healthy(model_id):
                with streams:
                    current_active = model_id
                    in_flight[model_id] += 1
                return
            others = [other for other in MODELS if other != model_id]
            # Wait for all active streams (including any still on model_id) to finish before restarting/switching.
            with streams:
                switching_to = model_id
                current_active = None
                drained = streams.wait_for(lambda: all(count == 0 for count in in_flight.values()), timeout=600)
            if not drained:
                with streams:
                    switching_to = None
                    streams.notify_all()
                raise TimeoutError("Timed out waiting for active streams to finish before switching models")
            try:
                started = time.monotonic()
                for other in others:
                    if container_running(other):
                        server_sh(other, "stop")
                server_sh(model_id, "start")
                log(f"{model_id}: ready after {time.monotonic() - started:.0f}s")
            except Exception:
                with streams:
                    switching_to = None
                    streams.notify_all()
                raise
            with streams:
                current_active = model_id
                switching_to = None
                in_flight[model_id] += 1
                streams.notify_all()
            return


def acquire_active_without_switch():
    """Reserve whichever model is currently active without triggering a model switch."""
    global current_active
    with streams:
        if switching_to is not None:
            return None
        candidate = current_active
        if candidate is not None:
            in_flight[candidate] += 1
    if candidate is not None:
        if healthy(candidate):
            return candidate
        with streams:
            in_flight[candidate] -= 1
            if current_active == candidate:
                current_active = None
            streams.notify_all()
    if not switch_lock.acquire(blocking=False):
        return None
    try:
        candidate = active_model()
        if candidate is None:
            return None
        with streams:
            current_active = candidate
            in_flight[candidate] += 1
        return candidate
    finally:
        switch_lock.release()


def release_model(model_id):
    with streams:
        in_flight[model_id] -= 1
        streams.notify_all()


def send_json(client, status, reason, value):
    body = json.dumps(value).encode()
    client.sendall(f"HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode() + body)


def error(client, status, reason, message):
    send_json(client, status, reason, {"error": {"code": status, "message": message, "type": "model_switcher"}})


def read_request(client):
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = client.recv(65536)
        if not chunk:
            return None
        data += chunk
        if len(data) > MAX_HEADER and b"\r\n\r\n" not in data:
            raise ValueError("request headers too large")
    head, body = data.split(b"\r\n\r\n", 1)
    if len(head) > MAX_HEADER:
        raise ValueError("request headers too large")
    lines = head.decode("latin-1").split("\r\n")
    parts = lines[0].split(" ", 2)
    if len(parts) != 3:
        raise ValueError("malformed request line")
    method, target, _ = parts
    headers = [tuple(part.strip() for part in line.split(":", 1)) for line in lines[1:] if ":" in line]
    names = {}
    content_lengths = []
    for name, value in headers:
        lower = name.lower()
        if lower == "transfer-encoding":
            raise ValueError("Transfer-Encoding request headers are not supported")
        if lower == "content-length":
            content_lengths.append(value)
        names[lower] = value
    if len(content_lengths) > 1:
        raise ValueError("duplicate Content-Length header")
    if content_lengths:
        raw_length = content_lengths[0]
        if not re.fullmatch(r"\d+", raw_length):
            raise ValueError("invalid Content-Length")
        length = int(raw_length)
    else:
        length = 0
    if length > MAX_BODY:
        raise BodyTooLargeError("request body too large")
    if "100-continue" in names.get("expect", "").lower() and len(body) < length:
        client.sendall(b"HTTP/1.1 100 Continue\r\n\r\n")
    while len(body) < length:
        chunk = client.recv(min(65536, length - len(body)))
        if not chunk:
            return None
        body += chunk
    return method, target, headers, names, body[:length]


def requested_model(target, names, body):
    query = parse_qs(urlsplit(target).query).get("model")
    if query:
        return query[0]
    if body and "json" in names.get("content-type", "json").lower():
        try:
            value = json.loads(body)
        except ValueError:
            return None
        if isinstance(value, dict) and isinstance(value.get("model"), str):
            return value["model"]
    return None


def relay(client, model_id, method, target, headers, body):
    port = MODELS[model_id]["port"]
    lines = [f"{method} {target} HTTP/1.1", f"Host: 127.0.0.1:{port}", "Connection: close"]
    lines += [f"{name}: {value}" for name, value in headers if name.lower() not in HOP_BY_HOP]
    upstream = None
    sent_to_client = False
    try:
        upstream = socket.create_connection(("127.0.0.1", port), timeout=10)
        upstream.settimeout(60)
        client.settimeout(60)
        upstream.sendall(("\r\n".join(lines) + "\r\n\r\n").encode("latin-1") + body)
        while True:
            readable, _, _ = select.select([upstream, client], [], [], 300)
            if not readable:
                log(f"{model_id}: relay timed out after 300s idle on {method} {urlsplit(target).path}; closing upstream")
                if not sent_to_client:
                    try:
                        error(client, 504, "Gateway Timeout", "Upstream model server timed out")
                    except OSError:
                        pass
                return
            if upstream in readable:
                chunk = upstream.recv(65536)
                if not chunk:
                    return
                sent_to_client = True
                try:
                    client.sendall(chunk)
                except (BrokenPipeError, ConnectionResetError, socket.timeout, OSError):
                    log(f"{model_id}: client disconnected from {method} {urlsplit(target).path}; closing upstream")
                    return
            if client in readable:
                try:
                    peer = client.recv(65536)
                except (BrokenPipeError, ConnectionResetError, OSError):
                    peer = b""
                if not peer:
                    log(f"{model_id}: client disconnected from {method} {urlsplit(target).path}; closing upstream")
                    return
    except OSError as exc:
        log(f"{model_id}: upstream error on {method} {urlsplit(target).path}: {exc}")
        if not sent_to_client:
            try:
                error(client, 502, "Bad Gateway", f"Upstream model server error: {exc}")
            except OSError:
                pass
    finally:
        if upstream is not None:
            upstream.close()


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        client = self.request
        client.settimeout(60)
        try:
            request = read_request(client)
        except BodyTooLargeError as exc:
            try:
                error(client, 413, "Payload Too Large", str(exc))
            except OSError:
                pass
            return
        except (ValueError, OSError) as exc:
            try:
                error(client, 400, "Bad Request", str(exc))
            except OSError:
                pass
            return
        if request is None:
            return
        method, target, headers, names, body = request
        path = urlsplit(target).path.rstrip("/")
        client.settimeout(None)
        try:
            if method == "GET" and path in ("/v1/models", "/models"):
                send_json(client, 200, "OK", {"object": "list", "data": [{"id": model_id, "object": "model", "created": 0, "owned_by": "llamacpp", "context_length": spec.get("context"), "meta": {"n_ctx": spec.get("context")}} for model_id, spec in MODELS.items()]})
                return
            if method == "GET" and path == "/health":
                send_json(client, 200, "OK", {"status": "ok", "active": active_model()})
                return
            model_id = requested_model(target, names, body)
            if model_id is not None and model_id not in MODELS:
                error(client, 404, "Not Found", f"Unknown model {model_id!r}. Available: {', '.join(MODELS)}")
                return
            if model_id is None:
                model_id = acquire_active_without_switch()
                if model_id is None:
                    error(client, 503, "Service Unavailable", "No model server is running. Send a request that names a model to start one.")
                    return
            else:
                try:
                    acquire_model(model_id)
                except Exception as exc:
                    log(f"{model_id}: switch failed: {exc}")
                    error(client, 503, "Service Unavailable", f"Could not start {model_id}: {exc}")
                    return
            try:
                relay(client, model_id, method, target, headers, body)
            finally:
                release_model(model_id)
        except OSError:
            pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    profiles = ", ".join(f"{model_id} (:{spec['port']})" for model_id, spec in MODELS.items())
    log(f"Model switcher on {HOST}:{PORT} for {profiles}")
    with Server((HOST, PORT), Handler) as server:
        def _shutdown(signum, _frame):
            log(f"Received signal {signum}; shutting down")
            threading.Thread(target=server.shutdown, daemon=True).start()
        signal.signal(signal.SIGTERM, _shutdown)
        signal.signal(signal.SIGINT, _shutdown)
        server.serve_forever()
