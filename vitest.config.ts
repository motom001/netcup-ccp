import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "server",
          globals: true,
          environment: "node",
          include: ["src/server/**/*.test.ts", "src/shared/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "web",
          globals: true,
          environment: "jsdom",
          include: ["src/web/**/*.test.ts?(x)"],
        },
      },
    ],
  },
});
