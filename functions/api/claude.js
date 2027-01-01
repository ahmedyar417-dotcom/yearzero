// Cloudflare Pages route for /api/claude (the handler itself is api/claude.js)
import handler from "../../api/claude.js";
import { fromVercel } from "../../cloudflare/vercel-adapter.js";

export const onRequest = fromVercel(handler);
