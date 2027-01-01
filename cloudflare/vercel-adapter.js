// Runs the Vercel-style handlers in api/ as Cloudflare Pages Functions, so the
// same code serves both hosts. Covers what those handlers use: req.method,
// req.query, req.headers, req.body (parsed JSON), res.setHeader, res.status,
// res.json and res.end. Cloudflare passes secrets as `env`; the handlers read
// them from process.env, so they are copied there on each request.
export function fromVercel(handler) {
  return async ({ request, env }) => {
    globalThis.process = globalThis.process || {};
    globalThis.process.env = { ...(globalThis.process.env || {}) };
    for (const [k, v] of Object.entries(env || {})) if (typeof v === "string") globalThis.process.env[k] = v;

    const url = new URL(request.url);
    const headers = {};
    request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    let body;
    if (request.method !== "GET" && request.method !== "HEAD") {
      const text = await request.text();
      if (text) {
        const isJson = (headers["content-type"] || "").includes("json") || /^[\[{]/.test(text.trim());
        try { body = isJson ? JSON.parse(text) : text; } catch { body = text; }
      }
    }
    const req = { method: request.method, url: url.pathname + url.search, headers, query: Object.fromEntries(url.searchParams), body };

    let status = 200;
    let response = null;
    const out = new Headers();
    const res = {
      get statusCode() { return status; },
      set statusCode(c) { status = c; },
      setHeader(k, v) { out.set(k, Array.isArray(v) ? v.join(", ") : String(v)); return res; },
      getHeader(k) { return out.get(k); },
      status(c) { status = c; return res; },
      json(obj) {
        if (!out.has("Content-Type")) out.set("Content-Type", "application/json; charset=utf-8");
        response = new Response(JSON.stringify(obj), { status, headers: out });
        return res;
      },
      send(b) {
        if (b !== null && typeof b === "object" && !(b instanceof ArrayBuffer) && !ArrayBuffer.isView(b)) return res.json(b);
        response = new Response(b ?? null, { status, headers: out });
        return res;
      },
      end(b) { response = new Response(b ?? null, { status, headers: out }); return res; },
    };

    try {
      await handler(req, res);
    } catch (e) {
      return new Response(JSON.stringify({ error: e?.message || "Server error" }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    return response || new Response(null, { status, headers: out });
  };
}
