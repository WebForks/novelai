import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

describe("API mutation boundary", () => {
  it("accepts a same-origin browser POST when Chromium omits Origin", () => {
    const request = new NextRequest("http://localhost:3000/api/stories", {
      method: "POST",
      headers: { "content-type": "application/json", referer: "http://127.0.0.1:3000/stories" },
      body: "{}",
    });
    expect(proxy(request).status).toBe(200);
  });

  it("rejects cross-origin and non-JSON mutations", () => {
    const crossOrigin = new NextRequest("http://localhost:3000/api/stories", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://attacker.test" },
      body: "{}",
    });
    expect(proxy(crossOrigin).status).toBe(403);
    const form = new NextRequest("http://localhost:3000/api/stories", {
      method: "POST",
      headers: { "content-type": "text/plain", origin: "http://localhost:3000" },
      body: "{}",
    });
    expect(proxy(form).status).toBe(415);
  });
});

describe("explicit LAN access", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function configuredProxy(hosts = "") {
    vi.stubEnv("TEXTSTUDIO_ALLOWED_HOSTS", hosts);
    vi.resetModules();
    // Startup configuration is read at module load, so a static import cannot isolate these cases.
    return (await import("@/proxy")).proxy;
  }

  it("keeps LAN hosts blocked unless explicitly allowed", async () => {
    const handle = await configuredProxy();
    expect(handle(new NextRequest("http://192.0.2.10:3001/api/stories")).status).toBe(403);
  });

  it("allows same-origin mutations on the configured LAN host only", async () => {
    const handle = await configuredProxy("192.0.2.10");
    const request = new NextRequest("http://192.0.2.10:3001/api/stories", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://192.0.2.10:3001" },
      body: "{}",
    });
    expect(handle(request).status).toBe(200);
    expect(handle(new NextRequest("http://192.0.2.11:3001/api/stories")).status).toBe(403);
    expect(handle(new NextRequest("http://192.0.2.10.attacker.test:3001/api/stories")).status).toBe(403);
  });

  it("checks the actual Host header even when Next normalizes the request URL", async () => {
    const handle = await configuredProxy("192.0.2.10");
    const request = new NextRequest("http://192.0.2.10:3001/api/stories", {
      headers: { host: "attacker.test:3001" },
    });
    expect(handle(request).status).toBe(403);
    const allowed = new NextRequest("http://192.0.2.10:3001/api/stories", {
      headers: { host: "192.0.2.10:3001" },
    });
    expect(handle(allowed).status).toBe(200);
  });

  it("uses the browser Host for same-origin checks behind Docker port mapping", async () => {
    const handle = await configuredProxy("192.0.2.10");
    const request = new NextRequest("http://0.0.0.0:3001/api/stories", {
      method: "POST",
      headers: { host: "192.0.2.10:3001", origin: "http://192.0.2.10:3001", "content-type": "application/json" },
      body: "{}",
    });
    expect(handle(request).status).toBe(200);
  });

  it("still rejects cross-origin mutations and cross-site reads on an allowed LAN host", async () => {
    const handle = await configuredProxy("192.0.2.10");
    const mutation = new NextRequest("http://192.0.2.10:3001/api/stories", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://attacker.test" },
      body: "{}",
    });
    expect(handle(mutation).status).toBe(403);
    const read = new NextRequest("http://192.0.2.10:3001/api/stories", {
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(handle(read).status).toBe(403);
  });

  // Tailscale Serve ends TLS on the host and forwards plain HTTP with the browser's Host kept and X-Forwarded-Proto: https,
  // from which Next builds the request URL; the port stays in the Host because the tailnet address isn't on 443.
  it("allows same-origin mutations on the tailnet HTTPS name behind Tailscale Serve", async () => {
    const handle = await configuredProxy("192.0.2.10,studio.example.com,studio-host.tail000000.ts.net");
    const origin = "https://studio-host.tail000000.ts.net:3001";
    const request = new NextRequest("https://0.0.0.0:3001/api/stories", {
      method: "POST",
      headers: { host: "studio-host.tail000000.ts.net:3001", origin, "content-type": "application/json" },
      body: "{}",
    });
    expect(handle(request).status).toBe(200);
    expect(handle(new NextRequest("https://0.0.0.0:3001/stories", { headers: { host: "other-node.tail000000.ts.net:3001" } })).status).toBe(403);
    const plainOrigin = new NextRequest("https://0.0.0.0:3001/api/stories", {
      method: "POST",
      headers: { host: "studio-host.tail000000.ts.net:3001", origin: "http://studio-host.tail000000.ts.net:3001", "content-type": "application/json" },
      body: "{}",
    });
    expect(handle(plainOrigin).status).toBe(403);
  });

  it("applies the Host allowlist to pages, which render story data on the server", async () => {
    const handle = await configuredProxy("192.0.2.10");
    expect(handle(new NextRequest("http://192.0.2.10:3001/stories", { headers: { host: "attacker.test:3001" } })).status).toBe(403);
    expect(handle(new NextRequest("http://192.0.2.10:3001/stories", { headers: { host: "192.0.2.10:3001" } })).status).toBe(200);
  });

  it("allows same-origin mutations behind a standard-port HTTPS reverse proxy and strips ports in allowed hosts", async () => {
    const handle = await configuredProxy("192.0.2.10:3001,studio.example.com");
    const reverseProxied = new NextRequest("https://0.0.0.0:3001/api/stories", {
      method: "POST",
      headers: { host: "studio.example.com", origin: "https://studio.example.com", "content-type": "application/json" },
      body: "{}",
    });
    expect(handle(reverseProxied).status).toBe(200);
    expect(handle(new NextRequest("http://192.0.2.10:3001/api/stories", { headers: { host: "192.0.2.10:3001" } })).status).toBe(200);
    const emptyDelete = new NextRequest("https://0.0.0.0:3001/api/stories/123", {
      method: "DELETE",
      headers: { host: "studio.example.com", origin: "https://studio.example.com" },
    });
    expect(handle(emptyDelete).status).toBe(200);
    const badDelete = new NextRequest("https://0.0.0.0:3001/api/stories/123", {
      method: "DELETE",
      headers: { host: "studio.example.com", origin: "https://studio.example.com", "content-type": "text/plain" },
      body: "x",
    });
    expect(handle(badDelete).status).toBe(415);
  });
});
