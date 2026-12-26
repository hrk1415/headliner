/** Pure Node.js HTTP handler for Headliner's Primus zkTLS API. Mounted on `/api`.
 *
 * Endpoints:
 *   GET /api/primus/status                    -> attestor mode & configuration
 *   GET /api/primus/story?rank=1&fresh=1      -> attested Hacker News story snapshot
 *
 * The top-stories list is only used to pick an item id; the story itself is
 * fetched and signed by the Primus attestor.
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  AttestorError,
  createPrimusServiceFromEnv,
  PrimusService,
  type AttestOutcome,
} from "./primus";

export const TOP_URL = "https://hacker-news.firebaseio.com/v0/topstories.json";
export const RANK_MIN = 1;
export const RANK_MAX = 10;
export const TOP_TTL_MS = 60_000;
export const STORY_TTL_MS = 20_000;

export function itemUrlFor(id: number): string {
  return `https://hacker-news.firebaseio.com/v0/item/${id}.json`;
}

export function hnThreadUrl(id: number): string {
  return `https://news.ycombinator.com/item?id=${id}`;
}

/** Parse a 1-based rank from a query-string value; null when invalid. */
export function parseRank(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return RANK_MIN;
  if (!/^\d+$/.test(raw.trim())) return null;
  const rank = Number(raw);
  return rank >= RANK_MIN && rank <= RANK_MAX ? rank : null;
}

export function storyAgeSeconds(timeSec: number, nowMs: number): number {
  if (!timeSec) return 0;
  return Math.max(0, Math.floor(nowMs / 1000) - timeSec);
}

/** Score velocity, normalised to points per hour of age. */
export function pointsPerHour(score: number, timeSec: number, nowMs: number): number {
  const ageHours = storyAgeSeconds(timeSec, nowMs) / 3600;
  if (ageHours <= 0) return score;
  return score / ageHours;
}

export interface Story {
  id: number;
  title: string;
  by: string;
  score: number;
  type: string;
  timeSec: number;
  ageSeconds: number;
  url: string;
}

export interface StoryPayload {
  ok: true;
  rank: number;
  story: Story;
  derived: { pointsPerHour: number };
  attestation: unknown;
  verification: unknown;
  mode: "primus-network" | "local";
  modeLabel: string;
  attestorAddress: string;
  fallbackReason: string | null;
  cachedAt: string;
}

export interface PrimusApiHandlerOptions {
  primus?: PrimusService;
  /** Override the top-stories list URL (tests point this at a loopback fixture). */
  topUrl?: string;
  /** Override the per-item URL (tests point this at a loopback fixture). */
  itemUrl?: (id: number) => string;
  now?: () => number;
  topTtlMs?: number;
  storyTtlMs?: number;
  fetchImpl?: typeof fetch;
}

export interface PrimusApiHandler {
  (req: IncomingMessage, res: ServerResponse): Promise<void>;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(payload, "utf8")),
    "cache-control": "no-store",
  });
  res.end(payload);
}

class TopListError extends Error {}

export function createPrimusApiHandler(options: PrimusApiHandlerOptions = {}): PrimusApiHandler {
  const primus = options.primus ?? createPrimusServiceFromEnv("headliner");
  const topUrl = options.topUrl ?? TOP_URL;
  const itemUrl = options.itemUrl ?? itemUrlFor;
  const now = options.now ?? (() => Date.now());
  const topTtlMs = options.topTtlMs ?? TOP_TTL_MS;
  const storyTtlMs = options.storyTtlMs ?? STORY_TTL_MS;
  const doFetch = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const topCache = { ids: null as number[] | null, expiresAt: 0 };
  const storyCache = new Map<number, { expiresAt: number; payload: StoryPayload }>();

  async function topStoryIds(): Promise<number[]> {
    if (topCache.ids && topCache.expiresAt > now()) return topCache.ids;
    let ids: number[];
    try {
      const response = await doFetch(topUrl, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new TopListError(`Top stories responded HTTP ${response.status}`);
      const parsed: unknown = await response.json();
      if (!Array.isArray(parsed)) throw new TopListError("Top stories was not a list");
      ids = parsed.filter((value): value is number => typeof value === "number" && Number.isInteger(value) && value > 0);
      if (ids.length === 0) throw new TopListError("Top stories list is empty");
    } catch (error) {
      if (error instanceof TopListError) throw error;
      throw new TopListError(
        `Could not load the Hacker News front page: ${error instanceof Error ? error.message : "network error"}`,
      );
    }
    topCache.ids = ids;
    topCache.expiresAt = now() + topTtlMs;
    return ids;
  }

  async function buildStory(rank: number, fresh: boolean): Promise<StoryPayload> {
    let ids: number[];
    try {
      ids = await topStoryIds();
    } catch (error) {
      throw new TopListError(error instanceof Error ? error.message : "Top stories unavailable");
    }
    const id = ids[rank - 1];
    if (id === undefined) {
      throw new AttestorError("The front page has no story at that rank right now.", "rank_unavailable");
    }

    const cached = storyCache.get(id);
    if (!fresh && cached && cached.expiresAt > now()) return cached.payload;

    const outcome: AttestOutcome = await primus.attest({
      request: { url: itemUrl(id), method: "GET", headers: { accept: "application/json" } },
      resolves: [
        { keyName: "id", parseType: "json", parsePath: "$.id" },
        { keyName: "title", parseType: "json", parsePath: "$.title" },
        { keyName: "by", parseType: "json", parsePath: "$.by" },
        { keyName: "score", parseType: "json", parsePath: "$.score" },
        { keyName: "type", parseType: "json", parsePath: "$.type" },
        { keyName: "time", parseType: "json", parsePath: "$.time" },
      ],
      conditions: [
        [{ field: "title", op: "!=", value: "" }],
        [{ field: "type", op: "=", value: "story" }],
      ],
      recipient: "0x00000000000000000000000000000000000000aa",
      additionParams: { app: "headliner", purpose: "hn-story-snapshot", rank: String(rank) },
    });

    const parsed = (() => {
      try {
        return JSON.parse(String(outcome.attestation.data ?? "{}")) as Record<string, unknown>;
      } catch {
        return {} as Record<string, unknown>;
      }
    })();

    const storyId = Number(parsed.id ?? id);
    const timeSec = Number(parsed.time ?? 0);
    const score = Number(parsed.score ?? 0);
    const story: Story = {
      id: storyId,
      title: String(parsed.title ?? ""),
      by: String(parsed.by ?? ""),
      score,
      type: String(parsed.type ?? "story"),
      timeSec,
      ageSeconds: storyAgeSeconds(timeSec, now()),
      url: hnThreadUrl(storyId),
    };

    const payload: StoryPayload = {
      ok: true,
      rank,
      story,
      derived: { pointsPerHour: pointsPerHour(score, timeSec, now()) },
      attestation: outcome.attestation,
      verification: outcome.verification,
      mode: outcome.mode,
      modeLabel: outcome.modeLabel,
      attestorAddress: outcome.attestorAddress,
      fallbackReason: outcome.fallbackReason,
      cachedAt: new Date(now()).toISOString(),
    };
    storyCache.set(storyId, { expiresAt: now() + storyTtlMs, payload });
    return payload;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;

    if (pathname === "/api/primus/status") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use GET." } });
        return;
      }
      sendJson(res, 200, primus.status());
      return;
    }

    if (pathname === "/api/primus/story") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use GET." } });
        return;
      }
      const rank = parseRank(url.searchParams.get("rank"));
      if (rank === null) {
        sendJson(res, 400, {
          error: {
            code: "invalid_rank",
            message: `Rank must be a whole number from ${RANK_MIN} to ${RANK_MAX}.`,
          },
        });
        return;
      }
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        sendJson(res, 200, await buildStory(rank, fresh));
      } catch (error) {
        if (error instanceof TopListError) {
          sendJson(res, 502, {
            error: { code: "front_page_unavailable", message: error.message },
          });
          return;
        }
        if (error instanceof AttestorError) {
          if (error.code === "upstream_not_found") {
            sendJson(res, 404, {
              error: { code: "story_not_found", message: "Hacker News has no item for that story." },
            });
            return;
          }
          if (error.code === "rank_unavailable") {
            sendJson(res, 404, { error: { code: "rank_unavailable", message: error.message } });
            return;
          }
          sendJson(res, 502, { error: { code: error.code, message: error.message } });
          return;
        }
        sendJson(res, 502, {
          error: {
            code: "attestation_failed",
            message: error instanceof Error ? error.message : "The story could not be attested.",
          },
        });
      }
      return;
    }

    if (pathname === "/api/primus/agent-proof") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use GET." } });
        return;
      }
      const rank = parseRank(url.searchParams.get("rank"));
      if (rank === null) {
        sendJson(res, 400, {
          error: {
            code: "invalid_rank",
            message: `Rank must be a whole number from ${RANK_MIN} to ${RANK_MAX}.`,
          },
        });
        return;
      }
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        const storyPayload = await buildStory(rank, fresh);
        const contentHash = createHash("sha256")
          .update(JSON.stringify(storyPayload.story))
          .digest("hex");
        sendJson(res, 200, {
          ok: true,
          agentProtocol: "primus-zktls-agent-v1",
          attMode: primus.attMode,
          sourceUrl: itemUrl(storyPayload.story.id),
          contentHash: `0x${contentHash}`,
          story: storyPayload.story,
          attestation: storyPayload.attestation,
          verification: storyPayload.verification,
        });
      } catch (error) {
        sendJson(res, 502, {
          error: {
            code: error instanceof AttestorError ? error.code : "attestation_failed",
            message: error instanceof Error ? error.message : "Could not build agent proof.",
          },
        });
      }
      return;
    }

    sendJson(res, 404, { error: { code: "not_found", message: "Unknown Primus API endpoint." } });
  }

  return Object.assign(handle, {
    close: async () => {
      await primus.close();
    },
  });
}

export function createPrimusServer(options: PrimusApiHandlerOptions = {}): ReturnType<typeof createServer> {
  const handle = createPrimusApiHandler(options);
  return createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "internal_error", message: "Internal server error." } }));
      }
    });
  });
}
