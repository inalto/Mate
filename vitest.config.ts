import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    // katex.css is imported with ?raw (inlined into SVG foreignObjects); keep its text in tests.
    // base.css is read as text by styles/__tests__ (rules that must not collide).
    css: { include: [/katex.min.css/, /styles\/base\.css/] },
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test/setupI18n.ts"],
  },
});
