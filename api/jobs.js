// AI jobs that the PC worker runs with Claude Code.
// POST /api/jobs { prompt, images?: [base64 jpeg], opts? } -> { id }
// POST /api/jobs { cancel: id }                            -> { ok }
// GET  /api/jobs?id=ID -> { status: queued|running|done|failed|cancelled, result?, error?, queuedAt, startedAt? }
// GET  /api/jobs?worker=1 -> { lastSeen } (when the PC last checked in)
import { randomBytes } from "node:crypto";
import { redis, k, guard, NS, QUEUE } from "./_kit.js";

const MAX_IMAGES = 4, MAX_IMG = 900_000, MAX_PROMPT = 200_000, TTL = 60 * 60 * 24 * 2;

export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

export default async function handler(req, res) {
  if (!guard(req, res, ["GET", "POST"])) return;
  try {
    if (req.method === "GET") {
      if (req.query.worker) return res.json({ lastSeen: Number((await redis.get("worker:lastSeen")) || 0) || null });
      const id = String(req.query.id || "");
      if (!/^[a-f0-9]{16}$/.test(id)) return res.status(400).json({ error: "bad id" });
      const job = await redis.get(k.job(id));
      if (!job) return res.status(404).json({ error: "not found" });
      const j = typeof job === "string" ? JSON.parse(job) : job;
      return res.json({ status: j.status, result: j.result, error: j.error, queuedAt: j.queuedAt, startedAt: j.startedAt });
    }

    const body = req.body || {};
    if (body.cancel) {
      const id = String(body.cancel);
      if (!/^[a-f0-9]{16}$/.test(id)) return res.status(400).json({ error: "bad id" });
      const job = await redis.get(k.job(id));
      if (job) {
        const j = typeof job === "string" ? JSON.parse(job) : job;
        if (j.status === "queued" || j.status === "running") { j.status = "cancelled"; await redis.set(k.job(id), JSON.stringify(j), { ex: TTL }); }
      }
      return res.json({ ok: true });
    }

    const prompt = String(body.prompt || "");
    const images = Array.isArray(body.images) ? body.images : [];
    if (!prompt || prompt.length > MAX_PROMPT) return res.status(400).json({ error: "bad prompt" });
    if (images.length > MAX_IMAGES || images.some((b) => typeof b !== "string" || b.length > MAX_IMG || !/^[A-Za-z0-9+/=]+$/.test(b)))
      return res.status(400).json({ error: "bad images" });

    const id = randomBytes(8).toString("hex");
    // images go up one per request so no single call crosses the 1 MB database limit
    for (let i = 0; i < images.length; i++) await redis.set(k.img(id, i), images[i], { ex: TTL });
    const job = { id, app: NS, status: "queued", prompt, imageCount: images.length, opts: body.opts || {}, queuedAt: Date.now() };
    await redis.set(k.job(id), JSON.stringify(job), { ex: TTL });
    await redis.lpush(QUEUE, `${NS}:${id}`);
    return res.json({ id });
  } catch (e) {
    console.error("jobs error", e && e.message);
    return res.status(500).json({ error: "server" });
  }
}
