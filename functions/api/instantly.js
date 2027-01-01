// Cloudflare Pages route for /api/instantly (the handler itself is api/instantly.js)
import handler from "../../api/instantly.js";
import { fromVercel } from "../../cloudflare/vercel-adapter.js";

export const onRequest = fromVercel(handler);
