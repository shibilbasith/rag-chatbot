import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    tailwindcss(),
    react(),
    babel({
      plugins: [["babel-plugin-react-compiler", {}]],
    }),
  ],
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(__dirname, "./src") },
      // pdf.js 6 relies on very new JS built-ins (Uint8Array.toHex/toBase64);
      // its "legacy" build ships polyfills so older browsers work too.
      { find: /^pdfjs-dist$/, replacement: "pdfjs-dist/legacy/build/pdf.mjs" },
    ],
  },
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://localhost:8010", changeOrigin: true } },
  },
});
