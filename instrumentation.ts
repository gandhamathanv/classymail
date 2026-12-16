export function register() {
  if (process.env.NODE_ENV === "development" && process.env.PUBLIC_URL) {
    console.warn(
      "\n!!! WARNING: PUBLIC_URL is set while running the Next dev server. " +
        "The dev server exposes unauthenticated endpoints (/_next/mcp, /__nextjs_*) before proxy.ts runs. " +
        "Do not tunnel the dev server; use `npm run build && npm start`. !!!\n",
    );
  }
}
