// Cloudflare Pages route for /api/health-today (the handler itself is api/health-today.js)
import handler from "../../api/health-today.js";
import { fromVercel } from "../../cloudflare/vercel-adapter.js";

export const onRequest = fromVercel(handler);
