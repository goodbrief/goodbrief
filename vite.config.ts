import { readFileSync } from "node:fs";
import path from "node:path";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import { DEFAULT_PUBLIC_API_ORIGIN, validateOrigin } from "./api/src/lib/publicOrigins.ts";
import { resolveScheduleTimeZone } from "./api/src/lib/scheduleTimeZone.ts";

export default defineConfig(({ mode, command }) => {
  const { VITE_API_URL, VITE_SCHEDULE_TIME_ZONE } = loadEnv(mode, import.meta.dirname, ["VITE_API_URL", "VITE_SCHEDULE_TIME_ZONE"]);
  const scheduleTimeZone = resolveScheduleTimeZone("VITE_SCHEDULE_TIME_ZONE", VITE_SCHEDULE_TIME_ZONE);
  const apiOrigin = VITE_API_URL
    ? validateOrigin("VITE_API_URL", VITE_API_URL, command === "serve" || mode === "development")
    : "";

  return {
    server: {
      host: "::",
      port: 8080,
      hmr: { overlay: false },
    },
    define: {
      "import.meta.env.VITE_API_URL": JSON.stringify(apiOrigin),
      "import.meta.env.VITE_SCHEDULE_TIME_ZONE": JSON.stringify(scheduleTimeZone),
    },
    plugins: [
      react(),
      {
        name: "reader-security-headers",
        generateBundle() {
          const template = readFileSync(path.join(import.meta.dirname, "public/_headers"), "utf8");
          this.emitFile({ type: "asset", fileName: "_headers",
            source: template.replaceAll("{{API_ORIGIN}}", apiOrigin || DEFAULT_PUBLIC_API_ORIGIN) });
        },
      },
    ],
    resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
  };
});
