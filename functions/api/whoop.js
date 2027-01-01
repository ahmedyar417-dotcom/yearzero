// Cloudflare Pages route for /api/whoop (the handler itself is api/whoop.js)
import handler from "../../api/whoop.js";
import { fromVercel } from "../../cloudflare/vercel-adapter.js";

export const onRequest = fromVercel(handler);
