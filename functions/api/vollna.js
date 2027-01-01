// Cloudflare Pages route for /api/vollna (the handler itself is api/vollna.js)
import handler from "../../api/vollna.js";
import { fromVercel } from "../../cloudflare/vercel-adapter.js";

export const onRequest = fromVercel(handler);
