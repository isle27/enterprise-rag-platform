import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test("routes API requests to the hosted API and excludes assets from SPA fallback", async () => {
  vi.stubEnv("CITEFRAME_API_ORIGIN", "https://api.example.com/");
  const { config } = await import("../vercel");
  expect(config.rewrites[0]).toEqual({
    source: "/api/:path*",
    destination: "https://api.example.com/api/:path*",
  });
  const fallback = config.rewrites[1];
  const pattern = new RegExp("^/" + fallback.source.slice("/:path(".length, -1) + "$");
  expect(pattern.test("/observability/trace-id")).toBe(true);
  expect(pattern.test("/api/health")).toBe(false);
  expect(pattern.test("/assets/index.js")).toBe(false);
  expect(fallback.destination).toBe("/index.html");
});

test("reports an unset hosted API origin", async () => {
  vi.stubEnv("CITEFRAME_API_ORIGIN", "");
  await expect(import("../vercel")).rejects.toThrow("Set CITEFRAME_API_ORIGIN");
});

test("rejects local endpoints and origins with credentials or a path", async () => {
  for (const origin of ["http://localhost:8000", "https://192.168.1.1", "https://api.example.com/api", "https://user:secret@api.example.com"]) {
    vi.resetModules();
    vi.stubEnv("CITEFRAME_API_ORIGIN", origin);
    await expect(import("../vercel")).rejects.toThrow("public HTTPS DNS origin");
  }
});
