import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Clock,
  Flame,
  Newspaper,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import {
  ApiError,
  fetchPrimusStatus,
  fetchStory,
  type PrimusStatus,
  type StoryAttestation,
} from "./lib/primus";

const RANKS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

function timeAgo(seconds: number): string {
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  if (hours < 24) return remMinutes ? `${hours}h ${remMinutes}m ago` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export default function App() {
  const [rank, setRank] = useState(1);
  const [data, setData] = useState<StoryAttestation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<PrimusStatus | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    fetchPrimusStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  const load = useCallback(async (nextRank: number, fresh: boolean) => {
    const ticket = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const next = await fetchStory(nextRank, fresh);
      if (ticket === requestId.current) setData(next);
    } catch (err) {
      if (ticket === requestId.current) {
        setError(err instanceof ApiError ? err.message : "Could not reach the attestor.");
      }
    } finally {
      if (ticket === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(rank, false);
  }, [rank, load]);

  const attested = data?.verification?.valid === true;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <Newspaper size={19} />
          </span>
          <div>
            <h1>Headliner</h1>
            <p>Attested Hacker News snapshots</p>
          </div>
        </div>
        <span className="primus-pill" title={status?.fallbackReason ?? "Primus zkTLS"}>
          <ShieldCheck size={14} aria-hidden="true" />
          {status?.networkConfigured && !status.fallbackReason
            ? "Primus Network"
            : "Primus zkTLS · demo attestor"}
        </span>
      </header>

      <main className="main">
        <section className="hero">
          <p className="eyebrow">Primus zkTLS · Hacker News front page</p>
          <h2>The front page, frozen and signed.</h2>
          <p className="lede">
            Pick a rank from today&rsquo;s Hacker News front page. Headliner&rsquo;s attestor
            fetches that story and signs its exact title, author, score and timestamp — a
            snapshot nobody can quietly edit afterwards.
          </p>
        </section>

        <section className="rank-bar" role="group" aria-label="Front-page rank">
          {RANKS.map((value) => (
            <button
              key={value}
              type="button"
              className={`rank-chip${value === rank ? " is-active" : ""}`}
              onClick={() => setRank(value)}
              aria-pressed={value === rank}
              aria-label={`Rank ${value}`}
            >
              #{value}
            </button>
          ))}
        </section>

        <section className="panel" aria-live="polite">
          {loading && !data && (
            <div className="state">
              <span className="spinner" aria-hidden="true" />
              <p>Attesting story #{rank}…</p>
            </div>
          )}

          {error && (
            <div className="state state-error" role="alert">
              <p className="state-title">Could not attest that story</p>
              <p className="state-detail">{error}</p>
              <button type="button" className="btn" onClick={() => void load(rank, true)}>
                Try again
              </button>
            </div>
          )}

          {data && !error && (
            <>
              <div className="story-top">
                <div className="story-badges">
                  <span className="badge badge-rank">Rank #{data.rank} on Hacker News</span>
                  <span className="badge">{data.story.type}</span>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void load(rank, true)}
                  disabled={loading}
                >
                  <RefreshCw size={14} className={loading ? "spin" : ""} aria-hidden="true" />
                  Fresh attestation
                </button>
              </div>

              <h3 className="story-title">{data.story.title}</h3>
              <p className="story-byline">
                by <strong>{data.story.by}</strong> · item {data.story.id} ·{" "}
                {timeAgo(data.story.ageSeconds)}
              </p>

              <div className="stat-grid">
                <div className="stat">
                  <Flame size={16} aria-hidden="true" />
                  <span className="stat-label">Points</span>
                  <span className="stat-value">{data.story.score.toLocaleString("en-US")}</span>
                </div>
                <div className="stat">
                  <Clock size={16} aria-hidden="true" />
                  <span className="stat-label">Submitted</span>
                  <span className="stat-value">{timeAgo(data.story.ageSeconds)}</span>
                </div>
                <div className="stat">
                  <TrendingUp size={16} aria-hidden="true" />
                  <span className="stat-label">Velocity</span>
                  <span className="stat-value">{data.derived.pointsPerHour.toFixed(1)} pts/hr</span>
                </div>
              </div>

              <div className="story-actions">
                <a
                  className="btn btn-accent"
                  href={data.story.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Open discussion on Hacker News
                  <ArrowUpRight size={15} aria-hidden="true" />
                </a>
                <span className="story-note">
                  Snapshot taken {new Date(data.attestation.timestamp).toLocaleTimeString()}
                </span>
              </div>

              <div className="proof">
                <div className="proof-head">
                  <span className={`seal${attested ? " is-valid" : ""}`}>
                    <ShieldCheck size={15} aria-hidden="true" />
                    {attested ? "Verified by Primus zkTLS" : "Verification failed"}
                  </span>
                  <span className="mode-tag" title={data.modeLabel}>
                    {data.mode === "primus-network" ? "Primus Network" : "Local demo attestor"}
                  </span>
                </div>
                <dl className="proof-grid">
                  <div>
                    <dt>Attestor</dt>
                    <dd title={data.attestorAddress}>{shortAddress(data.attestorAddress)}</dd>
                  </div>
                  <div>
                    <dt>Attested at</dt>
                    <dd>{new Date(data.attestation.timestamp).toLocaleTimeString()}</dd>
                  </div>
                  <div>
                    <dt>Source</dt>
                    <dd title={data.attestation.request.url}>hacker-news.firebaseio.com</dd>
                  </div>
                  <div>
                    <dt>Item</dt>
                    <dd>{data.story.id}</dd>
                  </div>
                </dl>
                <details className="proof-details">
                  <summary>Inspect the signed story fields</summary>
                  <pre>{JSON.stringify(JSON.parse(data.attestation.data), null, 2)}</pre>
                </details>
              </div>
            </>
          )}
        </section>

        <footer className="footnote">
          <span>
            Stories from Hacker News&rsquo; public Firebase API, sealed server-side by the Primus
            zkTLS attestor.
          </span>
          <span>
            Developer: <strong>Hasinur</strong> · X:{" "}
            <a href="https://x.com/hasinur1995" target="_blank" rel="noreferrer noopener">
              @hasinur1995
            </a>{" "}
            · GitHub:{" "}
            <a href="https://github.com/hrk1415" target="_blank" rel="noreferrer noopener">
              github.com/hrk1415
            </a>
            {data ? ` · Cached ${new Date(data.cachedAt).toLocaleTimeString()}` : ""}
          </span>
        </footer>
      </main>
    </div>
  );
}
