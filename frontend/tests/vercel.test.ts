import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));

test("provides complete static configuration for Git import", () => {
  expect(existsSync(new URL("../vercel.ts", import.meta.url))).toBe(false);
  expect(config).toMatchObject({
    framework: "vite",
    installCommand: "npm ci",
    buildCommand: "npm run build",
    outputDirectory: "dist",
  });
  expect(config.rewrites).toHaveLength(2);
  for (const rewrite of config.rewrites) {
    expect(rewrite.destination).toEqual(expect.any(String));
    expect(rewrite.destination.length).toBeGreaterThan(0);
  }
});

test("proxies API paths to Render and marks their responses no-store", () => {
  expect(config.rewrites[0]).toEqual({
    source: "/api/:path*",
    destination: "https://enterprise-rag-platform-0ajl.onrender.com/api/:path*",
  });
  expect(config.headers).toEqual([
    { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
  ]);
});

test("serves SPA routes without swallowing API paths or built assets", () => {
  const fallback = config.rewrites[1];
  const source = fallback.source.match(/^\/:path\((.*)\)$/);
  expect(source).not.toBeNull();
  const pattern = new RegExp("^/" + source[1] + "$");
  for (const path of ["/", "/settings", "/observability/trace-id", "/apiary"]) {
    expect(pattern.test(path)).toBe(true);
  }
  for (const path of ["/api", "/api/auth/login", "/api/conversations/id/chat", "/assets", "/assets/index.js"]) {
    expect(pattern.test(path)).toBe(false);
  }
  expect(fallback.destination).toBe("/index.html");
});
