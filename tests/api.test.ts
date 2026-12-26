import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  RANK_MAX,
  RANK_MIN,
  STORY_TTL_MS,
  TOP_TTL_MS,
  createPrimusServer,
  hnThreadUrl,
  itemUrlFor,
  parseRank,
  pointsPerHour,
  storyAgeSeconds,
  type StoryPayload,
} from "../server/api";
import { PrimusService } from "../server/primus";

const FIXED_NOW = 1_767_268_800_000;
let clock = FIXED_NOW;
const now = () => clock;
const HITS = { top: 0, item: 0 };

const TOP_IDS = [8863, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 4040];

function storyFor(id: number): Record<string, unknown> | null {
  if (id === 4040) return null;
  if (id === 8863) {
    return {
      by: "dhouston",
      descendants: 71,
      id: 8863,
      score: 104,
      time: 1767265200,
      title: "My YC app: Dropbox - Throw away your USB drive",
      type: "story",
      url: "http://www.getdropbox.com/u/2/screencast.html",
    };
  }
  const index = TOP_IDS.indexOf(id);
  if (index < 1) return null;
  return {
    by: `author${index}`,
    descendants: index * 10,
    id,
    score: 200 - index * 10,
    time: 1767265200 + index * 60,
    title: `Story number ${index}`,
    type: "story",
    url: `https://example.test/story-${index}`,
  };
}

let fixture: Server;
let fixtureUrl: string;
let primus: PrimusService;
let api: Server;
let apiUrl: string;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function shutdown(server: Server): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function get(pathname: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${apiUrl}${pathname}`, { headers: { accept: "application/json" } });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

beforeAll(async () => {
  fixture = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/topstories.json") {
      HITS.top += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(TOP_IDS));
      return;
    }
    const match = url.pathname.match(/^\/item\/(\d+)\.json$/);
    const id = match ? Number(match[1]) : 0;
    const story = storyFor(id);
    HITS.item += 1;
    if (!story) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify(null));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(story));
  });
  fixtureUrl = await listen(fixture);
  primus = new PrimusService({ scope: "headliner-test", now });
  api = createPrimusServer({
    primus,
    topUrl: `${fixtureUrl}/topstories.json`,
    itemUrl: (id) => `${fixtureUrl}/item/${id}.json`,
    now,
  });
  apiUrl = await listen(api);
});

afterAll(async () => {
  await shutdown(api);
  await shutdown(fixture);
  await primus.close();
});

describe("headliner helpers", () => {
  it("parses 1-based ranks from query strings", () => {
    expect(parseRank(null)).toBe(RANK_MIN);
    expect(parseRank("")).toBe(1);
    expect(parseRank("  ")).toBe(1);
    expect(parseRank("1")).toBe(1);
    expect(parseRank("10")).toBe(RANK_MAX);
    expect(parseRank(" 7 ")).toBe(7);
    expect(parseRank("0")).toBeNull();
    expect(parseRank("11")).toBeNull();
    expect(parseRank("-1")).toBeNull();
    expect(parseRank("2.5")).toBeNull();
    expect(parseRank("first")).toBeNull();
  });

  it("builds canonical URLs for the item endpoint and the HN thread", () => {
    expect(hnThreadUrl(8863)).toBe("https://news.ycombinator.com/item?id=8863");
    expect(itemUrlFor(8863)).toBe("https://hacker-news.firebaseio.com/v0/item/8863.json");
    expect(TOP_TTL_MS).toBeGreaterThan(STORY_TTL_MS);
  });

  it("computes story age and normalised voting velocity", () => {
    expect(storyAgeSeconds(0, FIXED_NOW)).toBe(0);
    expect(storyAgeSeconds(1767265200, FIXED_NOW)).toBe(3600);
    expect(storyAgeSeconds(1767268800 + 999, FIXED_NOW)).toBe(0);
    expect(pointsPerHour(104, 1767265200, FIXED_NOW)).toBeCloseTo(104, 5);
    expect(pointsPerHour(90, 1767267000, FIXED_NOW)).toBeCloseTo(180, 5);
    expect(pointsPerHour(42, 1767267000, FIXED_NOW)).toBeCloseTo(84, 5);
    expect(pointsPerHour(7, 0, FIXED_NOW)).toBe(7);
  });
});

describe("GET /api/primus/story", () => {
  it("attests the top story with a full HN item snapshot", async () => {
    HITS.top = 0;
    HITS.item = 0;
    const res = await get("/api/primus/story");
    expect(res.status).toBe(200);
    const body = res.body as StoryPayload & {
      attestation: { data: string; signatures: string[]; request: { url: string; method: string }; timestamp: number };
      verification: { valid: boolean; signer: string | null; signerKind: string };
    };
    expect(body.ok).toBe(true);
    expect(body.rank).toBe(1);
    expect(body.story).toEqual({
      id: 8863,
      title: "My YC app: Dropbox - Throw away your USB drive",
      by: "dhouston",
      score: 104,
      type: "story",
      timeSec: 1767265200,
      ageSeconds: 3600,
      url: "https://news.ycombinator.com/item?id=8863",
    });
    expect(body.derived.pointsPerHour).toBeCloseTo(104, 5);
    expect(body.mode).toBe("local");
    expect(body.verification.valid).toBe(true);
    expect(body.verification.signerKind).toBe("local");
    expect(body.verification.signer).toBe(body.attestorAddress);
    expect(body.attestation.request.url).toBe(`${fixtureUrl}/item/8863.json`);
    expect(body.attestation.signatures[0]).toMatch(/^0x[0-9a-f]{130}$/i);
    const signed = JSON.parse(body.attestation.data) as Record<string, unknown>;
    expect(signed).toEqual({ id: 8863, title: "My YC app: Dropbox - Throw away your USB drive", by: "dhouston", score: 104, type: "story", time: 1767265200 });
    expect(primus.verify(body.attestation as never).valid).toBe(true);
    expect(HITS.top).toBe(1);
    expect(HITS.item).toBe(1);
  });

  it("caches ranked stories and the top list, then re-attests with fresh=1", async () => {
    HITS.top = 0;
    HITS.item = 0;
    const second = (await get("/api/primus/story?rank=2")).body as StoryPayload;
    expect(second.rank).toBe(2);
    expect(second.story.id).toBe(1001);
    expect(second.story.title).toBe("Story number 1");
    expect(second.story.url).toBe(hnThreadUrl(1001));
    expect(second.derived.pointsPerHour).toBeCloseTo(190 / (3540 / 3600), 5);
    expect(HITS.top).toBe(0);
    expect(HITS.item).toBe(1);

    const repeated = (await get("/api/primus/story?rank=2")).body as StoryPayload;
    expect(HITS.item).toBe(1);
    expect(JSON.stringify(repeated.attestation)).toBe(JSON.stringify(second.attestation));

    clock += 1000;
    const fresh = (await get("/api/primus/story?rank=2&fresh=1")).body as StoryPayload;
    expect(HITS.item).toBe(2);
    expect(HITS.top).toBe(0);
    expect(JSON.stringify(fresh.attestation)).not.toBe(JSON.stringify(second.attestation));
    expect((fresh.verification as { valid: boolean }).valid).toBe(true);
  });

  it("refreshes the top list only after its own TTL", async () => {
    clock = FIXED_NOW + TOP_TTL_MS + 1;
    HITS.top = 0;
    HITS.item = 0;
    const res = await get("/api/primus/story?rank=3");
    expect(res.status).toBe(200);
    expect(HITS.top).toBe(1);
    expect((res.body as StoryPayload).story.id).toBe(1002);

    clock += STORY_TTL_MS + 1;
    const expired = await get("/api/primus/story?rank=3");
    expect((expired.body as StoryPayload).verification as { valid: boolean }).toBeTruthy();
    expect(HITS.top).toBe(1);
    expect(HITS.item).toBe(2);
    clock = FIXED_NOW;
  });

  it("rejects out-of-range and malformed ranks without touching upstreams", async () => {
    HITS.top = 0;
    HITS.item = 0;
    for (const rank of ["0", "11", "-3", "abc"]) {
      const res = await get(`/api/primus/story?rank=${rank}`);
      expect(res.status).toBe(400);
      expect((res.body as { error: { code: string } }).error.code).toBe("invalid_rank");
    }
    expect(HITS.top).toBe(0);
    expect(HITS.item).toBe(0);
  });

  it("maps a missing item to 404 story_not_found", async () => {
    HITS.item = 0;
    const res = await get("/api/primus/story?rank=10");
    expect(res.status).toBe(404);
    expect((res.body as { error: { code: string } }).error.code).toBe("story_not_found");
    expect(HITS.item).toBe(1);
  });

  it("rejects wrong methods and unknown endpoints", async () => {
    const post = await fetch(`${apiUrl}/api/primus/story?rank=1`, { method: "POST" });
    expect(post.status).toBe(405);
    const unknown = await get("/api/nope");
    expect(unknown.status).toBe(404);
    expect((unknown.body as { error: { code: string } }).error.code).toBe("not_found");
  });
});

describe("front page failures", () => {
  it("returns 502 front_page_unavailable when the top list cannot be loaded", async () => {
    const failing = createPrimusServer({
      primus,
      topUrl: "http://127.0.0.1:1/topstories.json",
      itemUrl: (id) => `http://127.0.0.1:1/item/${id}.json`,
      now,
      topTtlMs: 0,
    });
    const url = await listen(failing);
    try {
      const res = await fetch(`${url}/api/primus/story?rank=1`);
      expect(res.status).toBe(502);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("front_page_unavailable");
    } finally {
      await shutdown(failing);
    }
  });
});
