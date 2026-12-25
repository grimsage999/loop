import { serveStatic } from "hono/bun";
import type { ViteDevServer } from "vite";
import { createServer as createViteServer } from "vite";
import config from "./zosite.json";
import { Hono } from "hono";
import { createClientErrorHandler } from "./backend-lib/clientError";

// AI agents: read README.md for navigation and contribution guidance.
type Mode = "development" | "production";
const app = new Hono();

const mode: Mode =
  process.env.NODE_ENV === "production" ? "production" : "development";

/**
 * Add any API routes here.
 */
app.get("/api/hello-zo", (c) => c.json({ msg: "Hello from Zo" }));

// ---- Pilot access gate (private preview) ----
// When LOOP_PILOT_GATE_SECRET is set, all non-gate requests require a signed session cookie.
// Grant access via POST /api/pilot-access { "code": <LOOP_PILOT_GATE_CODE> }.
const PILOT_GATE_SECRET = process.env.LOOP_PILOT_GATE_SECRET || "";
const PILOT_GATE_CODE = process.env.LOOP_PILOT_GATE_CODE || "";
const PILOT_GATE_TTL_MS = 12 * 60 * 60 * 1000;
const gateEnabled = !!PILOT_GATE_SECRET;

function hmacHex(data: string): string {
  const hasher = new Bun.CryptoHasher("sha256", PILOT_GATE_SECRET);
  hasher.update(data);
  return hasher.digest("hex");
}

function makePilotCookie(): string {
  const exp = Date.now() + PILOT_GATE_TTL_MS;
  return `${exp}.${hmacHex("pilot:" + exp)}`;
}

function verifyPilotCookie(value: string | undefined): boolean {
  if (!value) return false;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return false;
  const expStr = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = hmacHex("pilot:" + expStr);
  if (sig.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function pilotGatePage(): Response {
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>Loop — Pilot Preview</title>
<style>
body{font-family:ui-serif,Georgia,serif;background:#FAF9F6;color:#1C1B1A;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px;}
.card{background:#fff;border:1px solid #E6E2D8;border-radius:16px;padding:32px;max-width:380px;width:100%;box-shadow:0 1px 3px rgba(28,27,26,.06);}
h1{font-size:22px;margin:0 0 6px;} p.sub{font-size:14px;color:#5C5954;margin:0 0 20px;}
input{width:100%;padding:12px 14px;border:1px solid #E6E2D8;border-radius:12px;font-size:15px;margin-bottom:12px;box-sizing:border-box;}
input:focus{outline:2px solid #E05A47;outline-offset:1px;}
button{width:100%;padding:12px;border:none;border-radius:12px;background:#E05A47;color:#fff;font-weight:600;font-size:15px;cursor:pointer;}
button:hover{background:#c94a38;}
.err{display:none;background:#FBEAE7;color:#A63A2B;font-size:13px;padding:10px 12px;border-radius:10px;margin-bottom:12px;}
</style></head>
<body><form class="card" id="f">
<h1>Loop pilot preview</h1>
<p class="sub">Enter the access code to continue.</p>
<div class="err" id="e">Incorrect code. Try again.</div>
<input id="c" type="password" autocomplete="off" placeholder="Access code" aria-label="Access code"/>
<button type="submit">Continue</button>
</form>
<script>
document.getElementById('f').addEventListener('submit',async(ev)=>{
ev.preventDefault();
const r=await fetch('/api/pilot-access',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:document.getElementById('c').value})});
if(r.ok){location.reload();}else{document.getElementById('e').style.display='block';}
});
</script></body></html>`;
  return new Response(html, { status: 401, headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } });
}

if (gateEnabled) {
  app.post("/api/pilot-access", async (c) => {
    let code = "";
    try {
      const body = await c.req.json();
      code = String(body?.code ?? "");
    } catch {
      return c.json({ ok: false }, 400);
    }
    if (!PILOT_GATE_CODE || code !== PILOT_GATE_CODE) {
      return c.json({ ok: false }, 401);
    }
    const cookie = makePilotCookie();
    c.header("Set-Cookie", `loop_pilot_gate=${cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(PILOT_GATE_TTL_MS / 1000)}`);
    return c.json({ ok: true });
  });

  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (path === "/api/pilot-access") return next();
    if (path.startsWith("/api/")) return c.json({ error: "Unauthorized" }, 401);
    const raw = c.req.header("Cookie") || "";
    const m = raw.match(/(?:^|;\s*)loop_pilot_gate=([^;]+)/);
    const value = m ? decodeURIComponent(m[1]) : undefined;
    if (!verifyPilotCookie(value)) return pilotGatePage();
    return next();
  });
}
// ---- End pilot access gate ----

// L37: client error beacon (sanitized, 2 KB cap, ~20/min per IP).
app.post("/api/client-error", createClientErrorHandler());

if (mode === "production") {
  configureProduction(app);
} else {
  await configureDevelopment(app);
}

/**
 * Determine port based on mode. In production, use the published_port if available.
 * In development, always use the local_port.
 * Ports are managed by the system and injected via the PORT environment variable.
 */
const port = process.env.PORT
  ? parseInt(process.env.PORT, 10)
  : mode === "production"
    ? (config.publish?.published_port ?? config.local_port)
    : config.local_port;

export default { fetch: app.fetch, port, idleTimeout: 255 };

/**
 * Configure routing for production builds.
 *
 * - Streams prebuilt assets from `dist`.
 * - Static files from `public/` are copied to `dist/` by Vite and served at root paths.
 * - Falls back to `index.html` for any other GET so the SPA router can resolve the request.
 */
function configureProduction(app: Hono) {
  app.use("/assets/*", serveStatic({ root: "./dist" }));
  app.get("/favicon.ico", (c) => c.redirect("/favicon.svg", 302));
  app.use(async (c, next) => {
    if (c.req.method !== "GET") return next();

    const path = c.req.path;
    if (path.startsWith("/api/") || path.startsWith("/assets/")) return next();

    const file = Bun.file(`./dist${path}`);
    if (await file.exists()) {
      const stat = await file.stat();
      if (stat && !stat.isDirectory()) {
        return new Response(file);
      }
    }

    return serveStatic({ path: "./dist/index.html" })(c, next);
  });
}

/**
 * Configure routing for development builds.
 *
 * - Boots Vite in middleware mode for transforms.
 * - Static files from `public/` are served at root paths (matching Vite convention).
 * - Mirrors production routing semantics so SPA routes behave consistently.
 */
async function configureDevelopment(app: Hono): Promise<ViteDevServer> {
  const vite = await createViteServer({
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
  });

  app.use("*", async (c, next) => {
    if (c.req.path.startsWith("/api/")) return next();
    if (c.req.path === "/favicon.ico") return c.redirect("/favicon.svg", 302);

    const url = c.req.path;
    try {
      if (url === "/" || url === "/index.html") {
        let template = await Bun.file("./index.html").text();
        template = await vite.transformIndexHtml(url, template);
        return c.html(template, {
          headers: { "Cache-Control": "no-store, must-revalidate" },
        });
      }

      const publicFile = Bun.file(`./public${url}`);
      if (await publicFile.exists()) {
        const stat = await publicFile.stat();
        if (stat && !stat.isDirectory()) {
          return new Response(publicFile, {
            headers: { "Cache-Control": "no-store, must-revalidate" },
          });
        }
      }

      let result;
      try {
        result = await vite.transformRequest(url);
      } catch {
        result = null;
      }

      if (result) {
        return new Response(result.code, {
          headers: {
            "Content-Type": "application/javascript",
            "Cache-Control": "no-store, must-revalidate",
          },
        });
      }

      let template = await Bun.file("./index.html").text();
      template = await vite.transformIndexHtml("/", template);
      return c.html(template, {
        headers: { "Cache-Control": "no-store, must-revalidate" },
      });
    } catch (error) {
      vite.ssrFixStacktrace(error as Error);
      console.error(error);
      return c.text("Internal Server Error", 500);
    }
  });

  return vite;
}
