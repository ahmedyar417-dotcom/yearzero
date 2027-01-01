// Cloudflare Pages route for /api/whoop-series (the handler itself is api/whoop-series.js)
import handler from "../../api/whoop-series.js";
import { fromVercel } from "../../cloudflare/vercel-adapter.js";

export const onRequest = fromVercel(handler);
