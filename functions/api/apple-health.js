// Cloudflare Pages route for /api/apple-health (the handler itself is api/apple-health.js)
import handler from "../../api/apple-health.js";
import { fromVercel } from "../../cloudflare/vercel-adapter.js";

export const onRequest = fromVercel(handler);
