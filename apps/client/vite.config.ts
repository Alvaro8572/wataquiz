import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  // Servir la carpeta /assets del repo (fotos de perfil, preguntas, etc.)
  publicDir: path.resolve(__dirname, "../../assets"),
  resolve: {
    alias: {
      "@wataquiz/shared": path.resolve(__dirname, "../../packages/shared/src/index.ts"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/socket.io": "http://localhost:4000",
    },
  },
});
