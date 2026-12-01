// GET  /api/db            -> { rev, cols: { name: { id: data } } }
// GET  /api/db?since=REV  -> { rev, same: true } when nothing changed (one cheap read)
// POST /api/db { op: "set"|"delete", col, id, data } -> { rev }
import { redis, k, guard, validCol, validSeg } from "./_kit.js";

const MAX_DOC = 900_000; // stays under Upstash's 1 MB request limit

export default async function handler(req, res) {
  if (!guard(req, res, ["GET", "POST"])) return;
  try {
    if (req.method === "GET") {
      const rev = Number((await redis.get(k.rev())) || 0);
      if (req.query.since !== undefined && Number(req.query.since) === rev) return res.json({ rev, same: true });
      const names = (await redis.smembers(k.cols())) || [];
      const cols = {};
      if (names.length) {
        const p = redis.pipeline();
        names.forEach((n) => p.hgetall(k.col(n)));
        const all = await p.exec();
        names.forEach((n, i) => {
          const h = all[i] || {};
          const o = {};
          for (const [id, v] of Object.entries(h)) o[id] = typeof v === "string" ? JSON.parse(v) : v;
          cols[n] = o;
        });
      }
      return res.json({ rev, cols });
    }

    const { op, col, id, data } = req.body || {};
    if (!validCol(col) || !validSeg(id)) return res.status(400).json({ error: "bad path" });
    const p = redis.pipeline();
    if (op === "set") {
      if (!data || typeof data !== "object" || Array.isArray(data)) return res.status(400).json({ error: "bad data" });
      const json = JSON.stringify(data);
      if (json.length > MAX_DOC) return res.status(413).json({ error: "too big" });
      p.hset(k.col(col), { [id]: json });
      p.sadd(k.cols(), col);
    } else if (op === "delete") {
      p.hdel(k.col(col), id);
    } else return res.status(400).json({ error: "bad op" });
    p.incr(k.rev());
    const out = await p.exec();
    return res.json({ rev: Number(out[out.length - 1]) });
  } catch (e) {
    console.error("db error", e && e.message);
    return res.status(500).json({ error: "server" });
  }
}
