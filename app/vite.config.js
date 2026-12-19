import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev and preview, /api/* is forwarded to the FastAPI backend (port 8000 by default,
// or set SPARESETU_API to point elsewhere).
const apiTarget = process.env.SPARESETU_API || "http://localhost:8000";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": apiTarget,
    },
  },
  preview: {
    proxy: {
      "/api": apiTarget,
    },
  },
});
