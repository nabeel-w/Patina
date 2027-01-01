// Shows the built site on this computer, under the same address as on GitHub Pages.
import { join } from "node:path";
import { BASE, root } from "./paths.ts";

const folder = join(root, "dist", "site");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 4321,
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (path === "/") return Response.redirect(`${BASE}/`);
    const file = path.startsWith(`${BASE}/`) ? path.slice(BASE.length) : "/404.html";
    const found = Bun.file(join(folder, file.endsWith("/") ? `${file}index.html` : file));
    if (await found.exists()) return new Response(found);
    return new Response(Bun.file(join(folder, "404.html")), { status: 404 });
  },
});
console.log(`http://localhost:${server.port}${BASE}/`);
