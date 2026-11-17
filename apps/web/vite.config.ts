import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The dashboard builds to dist/, which the worker serves as static assets, on the worker's own
// origin, so the session cookie and the API need nothing more. In dev, `pnpm dev` here rebuilds on
// every change and `wrangler dev` in apps/worker serves it.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
});
