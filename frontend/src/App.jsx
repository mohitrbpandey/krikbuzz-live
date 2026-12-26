import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

const BUCKETS = ["0-5", "6-10", "11+"];

function ballBadge(ball) {
  if (ball.is_wicket) return { label: "W", cls: "bg-rose-500 text-white ring-rose-400/50" };
  if (ball.extra_type === "wide") {
    return {
      label: "WD",
      cls: "bg-amber-100 text-amber-800 ring-amber-300 dark:bg-amber-500/20 dark:text-amber-300 dark:ring-amber-400/40",
    };
  }
  if (ball.extra_type === "noball") {
    return {
      label: "NB",
      cls: "bg-amber-100 text-amber-800 ring-amber-300 dark:bg-amber-500/20 dark:text-amber-300 dark:ring-amber-400/40",
    };
  }
  if (ball.runs_batter === 6) return { label: "6", cls: "bg-emerald-500 text-slate-950 ring-emerald-300/60" };
  if (ball.runs_batter === 4) return { label: "4", cls: "bg-sky-500 text-slate-950 ring-sky-300/60" };
  return {
    label: String(ball.runs_batter),
    cls: "bg-slate-200 text-slate-800 ring-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
  };
}

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem("kb_theme") || "light");
  const [feedFilter, setFeedFilter] = useState("current");
  const [matchId, setMatchId] = useState("demo");
  const [matches, setMatches] = useState([]);

  const [token, setToken] = useState(() => localStorage.getItem("kb_token") || "");
  const [user, setUser] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("kb_user") || "null");
    } catch {
      return null;
    }
  });

  const [match, setMatch] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("kb_cached_match") || "null");
    } catch {
      return null;
    }
  });
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chat, setChat] = useState([]);
  const [summary, setSummary] = useState(null);

  const [activeTab, setActiveTab] = useState("feed");
  const [wsStatus, setWsStatus] = useState("connecting");
  const [loading, setLoading] = useState(true);
  const [globalError, setGlobalError] = useState("");
  const [notifyEnabled, setNotifyEnabled] = useState(
    () => typeof Notification !== "undefined" && Notification.permission === "granted"
  );

  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState("login");
  const [authForm, setAuthForm] = useState({ name: "", email: "", password: "" });
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  const [predStatus, setPredStatus] = useState("");
  const [predBusy, setPredBusy] = useState(false);

  const [chatText, setChatText] = useState("");
  const [chatError, setChatError] = useState("");
  const [chatBusy, setChatBusy] = useState(false);

  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [askBusy, setAskBusy] = useState(false);
  const [listening, setListening] = useState(false);

  const lastSeqRef = useRef(0);
  const notifyRef = useRef(notifyEnabled);
  notifyRef.current = notifyEnabled;

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("kb_theme", theme);
  }, [theme]);

  const authHeaders = useMemo(
    () =>
      token
        ? { "Content-Type": "application/json", Authorization: `Bearer ${token}` }
        : { "Content-Type": "application/json" },
    [token]
  );

  const selectMatch = useCallback(
    (nextId) => {
      if (nextId === matchId) return;
      lastSeqRef.current = 0;
      setMatchId(nextId);
      setBalls([]);
      setSummary(null);
      setPredStatus("");
      setAnswer("");
      setChatError("");
      const cached = matches.find((m) => m.match_id === nextId);
      if (cached) setMatch(cached);
    },
    [matchId, matches]
  );

  const refreshMeta = useCallback(async () => {
    try {
      const [mRes, lRes, cRes] = await Promise.all([
        fetch("/api/matches"),
        fetch(`/api/matches/${matchId}/leaderboard`),
        fetch(`/api/matches/${matchId}/chat`),
      ]);
      if (mRes.ok) {
        const mData = await mRes.json();
        const list = mData.matches || [];
        setMatches(list);
        const found = list.find((m) => m.match_id === matchId) || list[0];
        if (found) {
          setMatch(found);
          localStorage.setItem("kb_cached_match", JSON.stringify(found));
        }
      }
      if (lRes.ok) {
        const lData = await lRes.json();
        setLeaderboard(lData.leaderboard || []);
      }
      if (cRes.ok) {
        const cData = await cRes.json();
        setChat(cData.messages || []);
      }
      setGlobalError("");
    } catch {
      setGlobalError("Offline or API unreachable — showing cached scorecard if available.");
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    refreshMeta();
    const id = setInterval(refreshMeta, 5000);
    return () => clearInterval(id);
  }, [refreshMeta]);

  useEffect(() => {
    let closed = false;
    let ws;
    let timer;

    const connect = () => {
      if (closed) return;
      setWsStatus("connecting");
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${proto}//${window.location.host}/ws?matchId=${matchId}&since=${lastSeqRef.current}`;
      ws = new WebSocket(url);

      ws.onopen = () => setWsStatus("live");

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "ball") {
            const seq = Number(msg.seq || 0);
            if (seq > lastSeqRef.current) lastSeqRef.current = seq;
            setBalls((prev) => {
              if (prev.some((b) => b.seq === seq)) return prev;
              return [msg, ...prev].slice(0, 80);
            });
            if (msg.scorecard) {
              setMatch((prev) => {
                const next =
                  prev && prev.match_id === matchId
                    ? {
                        ...prev,
                        innings: msg.innings ?? prev.innings,
                        current_over: msg.over ?? prev.current_over,
                        last_seq: seq,
                        scorecard: msg.scorecard,
                      }
                    : prev;
                if (next) localStorage.setItem("kb_cached_match", JSON.stringify(next));
                return next;
              });
            }
            if (
              msg.is_wicket &&
              notifyRef.current &&
              typeof Notification !== "undefined" &&
              Notification.permission === "granted"
            ) {
              new Notification("WICKET on Krikbuzz Live!", {
                body: `${msg.bowler} removes ${msg.batter} (${msg.innings}.${msg.over}.${msg.ball_in_over})`,
              });
            }
          } else if (msg.type === "commentary") {
            setBalls((prev) =>
              prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
            );
          } else if (msg.type === "chat") {
            setChat((prev) => (prev.some((c) => c.id === msg.id) ? prev : [...prev.slice(-39), msg]));
          } else if (msg.type === "innings_summary") {
            setSummary(msg);
          }
        } catch {
          // ignore malformed event
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setWsStatus("reconnecting");
        timer = setTimeout(connect, 1800);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      if (ws) ws.close();
    };
  }, [matchId]);

  async function toggleWicketAlerts() {
    if (typeof Notification === "undefined") return;
    if (Notification.permission === "granted") {
      setNotifyEnabled((v) => !v);
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifyEnabled(perm === "granted");
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    setAuthError("");
    setAuthBusy(true);
    try {
      const endpoint = authMode === "signup" ? "/api/auth/signup" : "/api/auth/login";
      const payload =
        authMode === "signup"
          ? authForm
          : { email: authForm.email, password: authForm.password };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.detail || "Authentication failed");
        return;
      }
      setToken(data.token);
      setUser(data.user);
      localStorage.setItem("kb_token", data.token);
      localStorage.setItem("kb_user", JSON.stringify(data.user));
      setAuthOpen(false);
      setAuthForm({ name: "", email: "", password: "" });
    } catch {
      setAuthError("Network error while signing in.");
    } finally {
      setAuthBusy(false);
    }
  }

  function logout() {
    setToken("");
    setUser(null);
    localStorage.removeItem("kb_token");
    localStorage.removeItem("kb_user");
  }

  const nextOver = (match?.current_over || 1) + 1;
  const targetInnings = match?.innings || 1;

  const visibleBalls = useMemo(() => {
    if (feedFilter === "all" || balls.length === 0) return balls;
    const latest = balls[0];
    return balls.filter((b) => b.innings === latest.innings && b.over === latest.over);
  }, [balls, feedFilter]);

  async function submitPrediction(bucket) {
    if (!token) {
      setAuthOpen(true);
      return;
    }
    setPredBusy(true);
    setPredStatus("");
    try {
      const res = await fetch(`/api/matches/${matchId}/predictions`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ innings: targetInnings, over: nextOver, bucket }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPredStatus(data.detail || "Could not place prediction.");
        return;
      }
      setPredStatus(`Locked in "${bucket}" for Innings ${targetInnings}, Over ${nextOver}.`);
      refreshMeta();
    } catch {
      setPredStatus("Network error while submitting prediction.");
    } finally {
      setPredBusy(false);
    }
  }

  async function sendChat(e) {
    e.preventDefault();
    if (!chatText.trim()) return;
    if (!token) {
      setAuthOpen(true);
      return;
    }
    setChatBusy(true);
    setChatError("");
    try {
      const res = await fetch(`/api/matches/${matchId}/chat`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ text: chatText.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setChatError(data.detail || "Message rejected.");
        return;
      }
      setChatText("");
    } catch {
      setChatError("Network error sending message.");
    } finally {
      setChatBusy(false);
    }
  }

  async function askMatch(e, overrideText) {
    if (e) e.preventDefault();
    const q = (overrideText ?? question).trim();
    if (!q) return;
    setAskBusy(true);
    setAnswer("");
    try {
      const res = await fetch(`/api/matches/${matchId}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q }),
      });
      const data = await res.json();
      setAnswer(res.ok ? data.answer : data.detail || "Unable to answer right now.");
    } catch {
      setAnswer("Network error reaching match analyst.");
    } finally {
      setAskBusy(false);
    }
  }

  function startVoiceAsk() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      setAnswer("Voice input is not supported in this browser; type your question instead.");
      return;
    }
    const rec = new SpeechRec();
    rec.lang = "en-IN";
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript || "";
      setQuestion(transcript);
      setListening(false);
      if (transcript) askMatch(null, transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  async function triggerAdminBall() {
    if (!token) return;
    await fetch(`/api/matches/${matchId}/simulate`, {
      method: "POST",
      headers: authHeaders,
    });
  }

  const sc = match?.scorecard || { runs: 0, wickets: 0, overs: "0.0", run_rate: 0 };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-[#070b14] dark:text-slate-100">
      <div className="mx-auto max-w-5xl px-3 pb-16 pt-4 sm:px-6">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500 font-black text-slate-950 shadow-lg shadow-emerald-500/20">
              KL
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900 dark:text-white sm:text-lg">
                Krikbuzz Live
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                AI Match Centre · Real-Time Feed
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${
                wsStatus === "live"
                  ? "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/30"
                  : "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/30"
              }`}
              aria-live="polite"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  wsStatus === "live"
                    ? "animate-pulse bg-emerald-500 dark:bg-emerald-400"
                    : "bg-amber-500 dark:bg-amber-400"
                }`}
              />
              {wsStatus === "live" ? "LIVE" : wsStatus}
            </span>

            <button
              type="button"
              onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
              className="rounded-lg bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800"
            >
              {theme === "light" ? "Dark Mode" : "Light Mode"}
            </button>

            <button
              type="button"
              onClick={toggleWicketAlerts}
              className="rounded-lg bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800"
            >
              {notifyEnabled ? "Alerts ON" : "Wicket Alerts"}
            </button>

            {user?.role === "admin" && (
              <button
                type="button"
                onClick={triggerAdminBall}
                className="rounded-lg bg-sky-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                +1 Ball
              </button>
            )}

            {user ? (
              <button
                type="button"
                onClick={logout}
                className="rounded-lg bg-white px-3 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800"
              >
                {user.name} · Logout
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthOpen(true)}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                Sign in
              </button>
            )}
          </div>
        </header>

        {matches.length > 0 && (
          <div
            aria-label="Ongoing matches"
            className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3"
          >
            {matches.map((m) => {
              const active = m.match_id === matchId;
              const msc = m.scorecard || { runs: 0, wickets: 0, overs: "0.0" };
              return (
                <button
                  key={m.match_id}
                  type="button"
                  onClick={() => selectMatch(m.match_id)}
                  className={`rounded-xl border px-3.5 py-2.5 text-left transition ${
                    active
                      ? "border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-500 dark:bg-emerald-950/30"
                      : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900/70 dark:hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold">
                    <span className="truncate text-emerald-700 dark:text-emerald-400">
                      {m.team_a} vs {m.team_b}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400">
                      Inn {m.innings} · M#{m.loop_number}
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-black text-slate-900 tabular-nums dark:text-white">
                    {m.batting_team || m.team_a} {msc.runs}/{msc.wickets}{" "}
                    <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                      ({msc.overs} ov)
                    </span>
                  </p>
                </button>
              );
            })}
          </div>
        )}

        {globalError && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
          >
            {globalError}
          </div>
        )}

        <section
          aria-label="Live scoreboard"
          aria-live="polite"
          className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 dark:border-slate-800 dark:bg-slate-900/80 dark:shadow-xl"
        >
          {loading && !match ? (
            <div className="animate-pulse space-y-3">
              <div className="h-4 w-48 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-10 w-36 rounded bg-slate-200 dark:bg-slate-800" />
            </div>
          ) : (
            <>
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
                <div>
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                      {match?.title || "IND vs AUS · Live T20 Showcase"}
                    </span>
                    <span>·</span>
                    <span>
                      {match?.innings === 2 ? "2nd Innings (Chase)" : "1st Innings"}
                    </span>
                    <span>·</span>
                    <span>Match #{match?.loop_number || 1}</span>
                    <span>·</span>
                    <span>Seq #{lastSeqRef.current || match?.last_seq || 0}</span>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-3">
                    <p className="text-4xl font-black tracking-tight text-slate-900 tabular-nums sm:text-5xl dark:text-white">
                      {match?.batting_team || match?.team_a || "IND"} {sc.runs}/{sc.wickets}
                    </p>
                    <p className="text-lg font-semibold text-slate-600 tabular-nums dark:text-slate-300">
                      ({sc.overs} / {match?.overs_per_innings || 10} ov)
                    </p>
                    <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 tabular-nums dark:bg-slate-800 dark:text-emerald-300">
                      CRR {Number(sc.run_rate || 0).toFixed(2)}
                    </span>
                    {match?.target && (
                      <span className="rounded-md bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-700 tabular-nums dark:bg-sky-950/60 dark:text-sky-300">
                        Target {match.target}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5" aria-label="Recent deliveries">
                  {balls
                    .slice(0, 6)
                    .reverse()
                    .map((b) => {
                      const badge = ballBadge(b);
                      return (
                        <span
                          key={b.seq}
                          title={`Seq ${b.seq}: ${b.batter} vs ${b.bowler}`}
                          className={`flex h-8 min-w-8 items-center justify-center rounded-full px-1.5 text-xs font-bold ring-1 ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      );
                    })}
                </div>
              </div>

              <div className="mt-4 grid gap-2 border-t border-slate-200 pt-3 text-xs sm:grid-cols-2 dark:border-slate-800">
                <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-950/60">
                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Batting · {match?.batting_team || match?.team_a || "IND"}
                  </p>
                  {(match?.batters || []).length === 0 ? (
                    <p className="text-slate-400">Waiting for first ball…</p>
                  ) : (
                    (match?.batters || []).slice(0, 2).map((b) => (
                      <p
                        key={b.batter}
                        className="flex justify-between text-slate-800 dark:text-slate-200"
                      >
                        <span>{b.batter}</span>
                        <span className="font-semibold tabular-nums">
                          {b.runs} ({b.balls}) · 4s:{b.fours} 6s:{b.sixes}
                        </span>
                      </p>
                    ))
                  )}
                </div>
                <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-950/60">
                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Bowling · {match?.bowling_team || match?.team_b || "AUS"}
                  </p>
                  {(match?.bowlers || []).length === 0 ? (
                    <p className="text-slate-400">Waiting for first ball…</p>
                  ) : (
                    (match?.bowlers || []).slice(0, 2).map((bw) => (
                      <p
                        key={bw.bowler}
                        className="flex justify-between text-slate-800 dark:text-slate-200"
                      >
                        <span>{bw.bowler}</span>
                        <span className="font-semibold tabular-nums">
                          {bw.wickets}/{bw.runs_conceded} ({Math.floor(bw.legal_balls / 6)}.
                          {bw.legal_balls % 6})
                        </span>
                      </p>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </section>

        {summary && (
          <section
            aria-label="Innings summary"
            className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-500/30 dark:bg-emerald-950/30"
          >
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                AI Innings {summary.innings} Highlights
              </h2>
              <button
                type="button"
                onClick={() => setSummary(null)}
                className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              >
                Dismiss
              </button>
            </div>
            <ul className="space-y-1 text-xs text-slate-700 sm:text-sm dark:text-slate-200">
              {(summary.highlights || []).map((line, i) => (
                <li key={i}>• {line}</li>
              ))}
            </ul>
          </section>
        )}

        <nav
          aria-label="Match sections"
          className="mb-4 grid grid-cols-4 gap-1.5 rounded-xl bg-white p-1 ring-1 ring-slate-200 lg:hidden dark:bg-slate-900/90 dark:ring-slate-800"
        >
          {[
            ["feed", "Balls"],
            ["predict", "Predict"],
            ["chat", "Chat"],
            ["ask", "Ask AI"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`rounded-lg py-2 text-xs font-semibold transition ${
                activeTab === key
                  ? "bg-emerald-500 text-slate-950"
                  : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="grid gap-4 lg:grid-cols-12">
          <section
            aria-label="Ball-by-ball feed"
            className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-7 lg:block dark:border-slate-800 dark:bg-slate-900/75 ${
              activeTab === "feed" ? "block" : "hidden"
            }`}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Ball-by-Ball Commentary
              </h2>
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setFeedFilter("current")}
                  className={`rounded-md px-2.5 py-1 font-medium ${
                    feedFilter === "current"
                      ? "bg-emerald-500 text-slate-950"
                      : "text-slate-600 dark:text-slate-300"
                  }`}
                >
                  Current Over
                </button>
                <button
                  type="button"
                  onClick={() => setFeedFilter("all")}
                  className={`rounded-md px-2.5 py-1 font-medium ${
                    feedFilter === "all"
                      ? "bg-emerald-500 text-slate-950"
                      : "text-slate-600 dark:text-slate-300"
                  }`}
                >
                  All Balls
                </button>
              </div>
            </div>

            {visibleBalls.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                Waiting for the next live delivery…
              </p>
            ) : (
              <ul className="max-h-[460px] space-y-2.5 overflow-y-auto pr-1">
                {visibleBalls.map((b) => {
                  const badge = ballBadge(b);
                  return (
                    <li
                      key={b.seq}
                      className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800/90 dark:bg-slate-950/60"
                    >
                      <span
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ring-1 ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            Inn {b.innings} · {b.over}.{b.ball_in_over} · {b.bowler} to {b.batter}
                          </span>
                          <span className="tabular-nums text-[11px] text-slate-400 dark:text-slate-500">
                            #{b.seq}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-700 sm:text-sm dark:text-slate-300">
                          {b.commentary || "Generating grounded AI commentary…"}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <div className="space-y-4 lg:col-span-5">
            <section
              aria-label="Over predictions and leaderboard"
              className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:block dark:border-slate-800 dark:bg-slate-900/75 ${
                activeTab === "predict" ? "block" : "hidden"
              }`}
            >
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Predict Over {nextOver}
                </h2>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  10 pts exact · 3 pts adjacent
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {BUCKETS.map((bucket) => (
                  <button
                    key={bucket}
                    type="button"
                    disabled={predBusy}
                    onClick={() => submitPrediction(bucket)}
                    className="rounded-xl border border-slate-300 bg-slate-50 py-2.5 text-xs font-bold text-slate-800 hover:border-emerald-500 hover:text-emerald-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:border-emerald-400 dark:hover:text-emerald-300"
                  >
                    {bucket} runs
                  </button>
                ))}
              </div>
              {predStatus && (
                <p role="status" className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">
                  {predStatus}
                </p>
              )}

              <h3 className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Live Leaderboard
              </h3>
              {leaderboard.length === 0 ? (
                <p className="text-xs text-slate-500">No predictions scored yet.</p>
              ) : (
                <ol className="space-y-1.5 text-xs">
                  {leaderboard.slice(0, 6).map((row, idx) => (
                    <li
                      key={row.user_id}
                      className="flex items-center justify-between rounded-lg bg-slate-100 px-3 py-1.5 dark:bg-slate-950/70"
                    >
                      <span className="text-slate-800 dark:text-slate-200">
                        #{idx + 1} {row.name}
                      </span>
                      <span className="font-bold text-emerald-600 tabular-nums dark:text-emerald-400">
                        {row.points} pts
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section
              aria-label="Ask the match AI"
              className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:block dark:border-slate-800 dark:bg-slate-900/75 ${
                activeTab === "ask" ? "block" : "hidden"
              }`}
            >
              <h2 className="mb-2 text-sm font-bold text-slate-900 dark:text-white">
                Ask the Match (Grounded AI)
              </h2>
              <form onSubmit={askMatch} className="flex gap-2">
                <label htmlFor="ask-input" className="sr-only">
                  Ask a question about the match
                </label>
                <input
                  id="ask-input"
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="Who is the top scorer?"
                  className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={startVoiceAsk}
                  aria-label="Voice question"
                  className={`rounded-xl px-2.5 py-2 text-xs font-semibold ring-1 ${
                    listening
                      ? "bg-rose-500 text-white ring-rose-400"
                      : "bg-slate-100 text-slate-700 ring-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-700"
                  }`}
                >
                  {listening ? "…" : "Mic"}
                </button>
                <button
                  type="submit"
                  disabled={askBusy}
                  className="rounded-xl bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {askBusy ? "…" : "Ask"}
                </button>
              </form>
              {answer && (
                <p className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950/80 dark:text-slate-200">
                  {answer}
                </p>
              )}
            </section>

            <section
              aria-label="Live fan chat"
              className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:block dark:border-slate-800 dark:bg-slate-900/75 ${
                activeTab === "chat" ? "block" : "hidden"
              }`}
            >
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Fan Chat</h2>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  5 msg / 10s · AI moderated
                </span>
              </div>
              <div className="mb-3 max-h-48 space-y-1.5 overflow-y-auto pr-1">
                {chat.length === 0 ? (
                  <p className="text-xs text-slate-500">Say hello to kick off match chat.</p>
                ) : (
                  chat.map((m) => (
                    <div
                      key={m.id}
                      className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs dark:bg-slate-950/70"
                    >
                      <span className="font-semibold text-sky-700 dark:text-sky-300">
                        {m.user_name}:{" "}
                      </span>
                      <span className="text-slate-800 dark:text-slate-200">{m.text}</span>
                    </div>
                  ))
                )}
              </div>
              <form onSubmit={sendChat} className="flex gap-2">
                <label htmlFor="chat-input" className="sr-only">
                  Chat message
                </label>
                <input
                  id="chat-input"
                  type="text"
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                  placeholder="Cheer your team…"
                  className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-emerald-400"
                />
                <button
                  type="submit"
                  disabled={chatBusy}
                  className="rounded-xl bg-sky-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                >
                  Send
                </button>
              </form>
              {chatError && (
                <p role="alert" className="mt-2 text-xs text-rose-600 dark:text-rose-400">
                  {chatError}
                </p>
              )}
            </section>
          </div>
        </div>

        {authOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Sign in or sign up"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          >
            <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {authMode === "signup" ? "Create Fan Account" : "Sign in to Krikbuzz Live"}
                </h2>
                <button
                  type="button"
                  onClick={() => setAuthOpen(false)}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                >
                  Close
                </button>
              </div>
              <form onSubmit={handleAuthSubmit} className="space-y-3">
                {authMode === "signup" && (
                  <input
                    type="text"
                    required
                    placeholder="Your name"
                    value={authForm.name}
                    onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                )}
                <input
                  type="email"
                  required
                  placeholder="Email"
                  value={authForm.email}
                  onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                <input
                  type="password"
                  required
                  placeholder="Password"
                  value={authForm.password}
                  onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                {authError && <p className="text-xs text-rose-600 dark:text-rose-400">{authError}</p>}
                <button
                  type="submit"
                  disabled={authBusy}
                  className="w-full rounded-xl bg-emerald-500 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {authBusy ? "Please wait…" : authMode === "signup" ? "Sign up" : "Log in"}
                </button>
              </form>
              <button
                type="button"
                onClick={() => {
                  setAuthError("");
                  setAuthMode(authMode === "signup" ? "login" : "signup");
                }}
                className="mt-3 w-full text-center text-xs text-slate-500 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-300"
              >
                {authMode === "signup"
                  ? "Already have an account? Log in"
                  : "New here? Create a fan account"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
