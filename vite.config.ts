import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The browser part goes to dist/web; the server serves it. `npm run dev` asks the server
// (`npm run dev:server`, port 8080) for /api.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/web", emptyOutDir: true },
  server: { proxy: { "/api": "http://localhost:8080" } },
});
