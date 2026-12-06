import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    name: "sap-ade-ui",
    include: ["src/**/*.test.{ts,tsx}"],
    hookTimeout: 15_000,
    testTimeout: 15_000,
  },
});
