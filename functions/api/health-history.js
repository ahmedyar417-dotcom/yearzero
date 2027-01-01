// Cloudflare Pages route for /api/health-history (the handler itself is api/health-history.js)
import handler from "../../api/health-history.js";
import { fromVercel } from "../../cloudflare/vercel-adapter.js";

export const onRequest = fromVercel(handler);
