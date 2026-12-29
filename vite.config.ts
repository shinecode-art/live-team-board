import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  build: { outDir: "../dist", emptyOutDir: true },
  plugins: [react()],
  server: {
    host: "127.0.0.1", // "localhost" can mean IPv6 only, which some computers block
    proxy: { "/api": { target: "http://127.0.0.1:8100", ws: true } },
  },
});
