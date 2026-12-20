import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import fs from "fs";
import path from "path";

function resolveClientBuildId(mode: string): string {
  const fromEnv = (
    process.env.VITE_BUILD_ID ||
    process.env.RENDER_GIT_COMMIT ||
    ""
  ).trim();
  if (fromEnv) return fromEnv;
  if (mode !== "production") return "dev";
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8")
    ) as { version?: unknown };
    if (typeof pkg.version === "string" && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    /* ignore */
  }
  return "dev";
}

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: {
    __APP_BUILD_ID__: JSON.stringify(resolveClientBuildId(mode)),
  },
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
}));
