// The HMS admin app for local tests: every call to the real server's port goes to the throwaway backend instead.
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)), web = path.resolve(here, "../../../hms-admin");
const load = async (file) => { const m = await import(path.join(web, "node_modules", file)); return m.default?.default || m.default; };
const react = await load("@vitejs/plugin-react/dist/index.js"), tailwind = await load("@tailwindcss/vite/dist/index.mjs");
const testServer = { name: "test-server-only", enforce: "pre", transform: (code, id) => (id.includes("/hms-admin/src/") && code.includes("localhost:3001") ? code.replaceAll("localhost:3001", "localhost:3101") : null) };
export default { root: web, plugins: [testServer, react(), tailwind()], cacheDir: path.join(process.env.TMPDIR || "/tmp", "hms-admin-e2e-vite"),
  server: { host: "127.0.0.1", fs: { allow: [web, here] } } };
