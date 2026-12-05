const configuredOrigin = (process.env.CITEFRAME_API_ORIGIN ?? process.env.INDEXROOM_API_ORIGIN)?.trim();
if (!configuredOrigin) {
  throw new Error("Set CITEFRAME_API_ORIGIN to the hosted FastAPI HTTPS origin.");
}

let api: URL;
try {
  api = new URL(configuredOrigin);
} catch {
  throw new Error("CITEFRAME_API_ORIGIN must be a public HTTPS DNS origin without a path or credentials.");
}
if (
  api.protocol !== "https:" ||
  api.username || api.password || api.pathname !== "/" || api.search || api.hash ||
  !api.hostname.includes(".") || /(?:^|\.)(?:localhost|local)$/.test(api.hostname) ||
  /^\d+\.\d+\.\d+\.\d+$/.test(api.hostname) || api.hostname.includes(":")
) {
  throw new Error("CITEFRAME_API_ORIGIN must be a public HTTPS DNS origin without a path or credentials.");
}

export const config = {
  framework: "vite",
  installCommand: "npm ci",
  buildCommand: "npm run build",
  outputDirectory: "dist",
  rewrites: [
    { source: "/api/:path*", destination: api.origin + "/api/:path*" },
    { source: "/:path((?!api(?:/|$)|assets(?:/|$)).*)", destination: "/index.html" },
  ],
  headers: [
    { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
  ],
};
