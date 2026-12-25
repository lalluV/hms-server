import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)), web = path.resolve(here, "../../../hms");
const reactMod = (await import(path.join(web, "node_modules/@vitejs/plugin-react/dist/index.js")));
const react = reactMod.default?.default || reactMod.default || reactMod;
export default { root: web, plugins: [react()], envPrefix: ["VITE_", "REACT_APP_"], appType: "spa",
  cacheDir: path.join(process.env.TMPDIR || "/tmp", "hms-e2e-vite"),
  resolve: { alias: { "firebase/firestore": path.join(here, "webmock/firestore.js") } },
  server: { host: "127.0.0.1", fs: { allow: [web, here] } } };
