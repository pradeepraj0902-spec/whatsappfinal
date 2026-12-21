import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": "http://localhost:3000",
      "/health": "http://localhost:3000"
    }
  },
  build: {
    rollupOptions: {
      external: [
        "@audio/decode-aac",
        "@audio/decode-ac3",
        "@audio/decode-dts",
        "@audio/decode-eac3"
      ]
    }
  }
});
