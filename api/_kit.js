// appkit server side: passcode check plus a small document store in Upstash Redis.
// Shared by every app; APP_NS keeps each app's data separate inside one database.
import { Redis } from "@upstash/redis";
import { timingSafeEqual } from "node:crypto";

export const redis = Redis.fromEnv(); // KV_REST_API_URL + KV_REST_API_TOKEN
export const NS = (process.env.APP_NS || "").trim();

export const k = {
  col: (c) => `${NS}:c:${c}`,      // hash: doc id -> JSON
  cols: () => `${NS}:cols`,        // set of collection names
  rev: () => `${NS}:rev`,          // bumps on every write, for cheap "anything new?" checks
  job: (id) => `${NS}:job:${id}`,  // one AI job
  img: (id, i) => `${NS}:job:${id}:img:${i}`,
};
export const QUEUE = "jobs:queue"; // shared by all apps; the PC worker drains it

export function authorized(req) {
  const expected = (process.env.APP_TOKEN || "").trim();
  const given = String(req.headers["x-app-token"] || "").trim();
  if (!NS || !expected || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export function guard(req, res, methods) {
  res.setHeader("Cache-Control", "no-store");
  if (!methods.includes(req.method)) { res.status(405).json({ error: "method" }); return false; }
  if (!authorized(req)) { res.status(401).json({ error: "unauthorized" }); return false; }
  return true;
}

const SEG = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
export const validSeg = (s) => typeof s === "string" && SEG.test(s) && s !== "." && s !== "..";
// "a/b/c" style collection paths are allowed; each segment must be safe.
export const validCol = (c) => typeof c === "string" && c.length <= 600 && c.split("/").every(validSeg);
