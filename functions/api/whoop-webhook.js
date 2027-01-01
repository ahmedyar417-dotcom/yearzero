// Cloudflare Pages route for /api/whoop-webhook (the handler itself is api/whoop-webhook.js)
import handler from "../../api/whoop-webhook.js";
import { fromVercel } from "../../cloudflare/vercel-adapter.js";

export const onRequest = fromVercel(handler);
