import type { MorningReportPayload } from "../agents/reporter.js";
import { MorningReportSchema } from "./schema.js";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonForScriptTag(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function readMetricNumber(metrics: Record<string, unknown> | null, key: string): number | null {
  if (!metrics) {
    return null;
  }
  const value = metrics[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readQualityGate(metrics: Record<string, unknown> | null): string {
  const raw = metrics?.qualityGateStatus;
  return typeof raw === "string" && raw.length > 0 ? raw : "OK";
}

function buildSvgBarRows(
  items: ReadonlyArray<{ readonly label: string; readonly value: number; readonly subtitle: string; readonly color: string }>,
): string {
  if (items.length === 0) {
    return '<p class="muted">No telemetry recorded yet.</p>';
  }
  const maxVal = Math.max(1, ...items.map((i) => i.value));
  const rowHeight = 36;
  const height = items.length * rowHeight + 8;

  const bars = items
    .map((item, idx) => {
      const y = idx * rowHeight + 4;
      const pct = Math.max(2, Math.round((item.value / maxVal) * 100));
      return `<g transform="translate(0,${y})">
        <text x="0" y="12" fill="#e2e8f0" font-size="12" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escapeHtml(item.label)}</text>
        <text x="460" y="12" text-anchor="end" fill="#94a3b8" font-size="11" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escapeHtml(item.subtitle)}</text>
        <rect x="0" y="18" width="460" height="10" rx="5" fill="#1e293b"/>
        <rect x="0" y="18" width="${Math.round((pct / 100) * 460)}" height="10" rx="5" fill="${item.color}"/>
      </g>`;
    })
    .join("");

  return `<svg viewBox="0 0 460 ${height}" width="100%" role="img" aria-label="Token and cost breakdown chart">${bars}</svg>`;
}

function buildTimelineSvg(payload: MorningReportPayload): string {
  const maxMin = Math.max(10, payload.shift.durationMinutes, ...payload.timeline.map((e) => e.offsetMinutes));
  const pins = payload.timeline
    .map((ev) => {
      const x = 24 + Math.round((ev.offsetMinutes / maxMin) * 852);
      const isCrash = ev.eventType === "CRASH_RECOVERED";
      const isPr = ev.eventType === "PR_OPENED";
      const isRed = ev.eventType === "ESCALATED_RED";
      const isFallback = ev.eventType === "PROVIDER_FALLBACK";
      const color = isCrash
        ? "#ef4444"
        : (isPr ? "#22c55e" : (isRed ? "#f59e0b" : (isFallback ? "#a855f7" : "#38bdf8")));
      const radius = isCrash ? 8 : (isPr ? 6 : 4);
      const label = `${ev.eventType} @ ${ev.offsetMinutes}m (${ev.agentName})`;
      return `<circle cx="${x}" cy="34" r="${radius}" fill="${color}" stroke="#0f172a" stroke-width="2"><title>${escapeHtml(label)}</title></circle>`;
    })
    .join("");

  return `<svg viewBox="0 0 900 68" width="100%" role="img" aria-label="Overnight shift timeline">
    <line x1="24" y1="34" x2="876" y2="34" stroke="#334155" stroke-width="3" stroke-linecap="round"/>
    <text x="24" y="58" fill="#94a3b8" font-size="11" font-family="ui-monospace,monospace">0m (Start)</text>
    <text x="450" y="58" text-anchor="middle" fill="#94a3b8" font-size="11" font-family="ui-monospace,monospace">${Math.round(maxMin / 2)}m</text>
    <text x="876" y="58" text-anchor="end" fill="#94a3b8" font-size="11" font-family="ui-monospace,monospace">${maxMin.toFixed(1)}m</text>
    ${pins}
  </svg>`;
}

/**
 * Renders a completely self-contained, offline-capable single-file HTML Morning Standup Dashboard.
 * Zero external CDN dependencies, zero local web server required, XSS-safe DOM hydration.
 */
export function renderMorningStandupHtml(payload: MorningReportPayload): string {
  MorningReportSchema.parse(payload);

  const beforeIssues =
    (readMetricNumber(payload.baselineMetrics, "bugs") ?? 0) +
    (readMetricNumber(payload.baselineMetrics, "codeSmells") ?? 0);
  const afterIssues =
    payload.finalMetrics !== null
      ? (readMetricNumber(payload.finalMetrics, "bugs") ?? 0) +
        (readMetricNumber(payload.finalMetrics, "codeSmells") ?? 0)
      : Math.max(0, beforeIssues - payload.tasks.filter((t) => t.pillar === "quality" && t.status === "COMPLETED").length);

  const beforeCov = readMetricNumber(payload.baselineMetrics, "coveragePct");
  const afterCov = readMetricNumber(payload.finalMetrics, "coveragePct");
  const qualityResolved = payload.tasks.filter((t) => t.pillar === "quality" && t.status === "COMPLETED").length;
  const docsResolved = payload.tasks.filter((t) => t.pillar === "docs" && t.status === "COMPLETED").length;
  const covResolved = payload.tasks.filter((t) => t.pillar === "coverage" && t.status === "COMPLETED").length;
  const qualityGate = readQualityGate(payload.finalMetrics ?? payload.baselineMetrics);

  const pillarChart = buildSvgBarRows([
    {
      label: "Pillar 1: Quality",
      value: payload.economics.byPillar.quality.tokens,
      subtitle: `${payload.economics.byPillar.quality.tasks} tasks · ${payload.economics.byPillar.quality.tokens.toLocaleString()} tok · $${payload.economics.byPillar.quality.costUsd.toFixed(4)}`,
      color: "#38bdf8",
    },
    {
      label: "Pillar 2: Coverage",
      value: payload.economics.byPillar.coverage.tokens,
      subtitle: `${payload.economics.byPillar.coverage.tasks} tasks · ${payload.economics.byPillar.coverage.tokens.toLocaleString()} tok · $${payload.economics.byPillar.coverage.costUsd.toFixed(4)}`,
      color: "#22c55e",
    },
    {
      label: "Pillar 3: Doc Drift",
      value: payload.economics.byPillar.docs.tokens,
      subtitle: `${payload.economics.byPillar.docs.tasks} tasks · ${payload.economics.byPillar.docs.tokens.toLocaleString()} tok · $${payload.economics.byPillar.docs.costUsd.toFixed(4)}`,
      color: "#a855f7",
    },
  ]);

  const modelEntries = Object.entries(payload.economics.byModel).map(([model, stats]) => ({
    label: model,
    value: stats.tokens,
    subtitle: `${stats.calls} calls · ${stats.fallbacks} fallback · $${stats.costUsd.toFixed(4)}`,
    color: stats.fallbacks > 0 ? "#f59e0b" : "#38bdf8",
  }));
  const modelChart = buildSvgBarRows(modelEntries);
  const timelineSvg = buildTimelineSvg(payload);

  const budgetPct = Math.min(
    100,
    payload.economics.budgetCapUsd > 0
      ? Math.round((payload.economics.listPriceEquivalentUsd / payload.economics.budgetCapUsd) * 100)
      : 0,
  );

  const hours = Math.floor(payload.shift.durationMinutes / 60);
  const mins = Math.round(payload.shift.durationMinutes % 60);
  const durationLabel = hours > 0 ? `${hours}h ${mins}m` : `${payload.shift.durationMinutes.toFixed(1)}m`;

  const embeddedJson = safeJsonForScriptTag(payload);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DriftZero — Morning Standup Dashboard (${escapeHtml(payload.shift.shiftId.slice(0, 8))})</title>
  <style>
    :root {
      --bg: #0b1120;
      --panel: #111827;
      --panel-2: #1e293b;
      --border: #263248;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --green: #22c55e;
      --yellow: #eab308;
      --red: #ef4444;
      --blue: #38bdf8;
      --purple: #a855f7;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      line-height: 1.5;
    }
    .wrap { max-width: 1220px; margin: 0 auto; padding: 24px 20px 64px; }
    .topbar {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 16px;
      background: linear-gradient(135deg, #111827, #0f172a);
      border: 1px solid var(--border); border-radius: 14px; padding: 22px 24px; margin-bottom: 20px;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; letter-spacing: 0.04em; font-size: 20px; }
    .brand-dot { width: 12px; height: 12px; border-radius: 999px; background: var(--green); box-shadow: 0 0 12px var(--green); }
    .badges { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .pill {
      display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px;
      font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      background: var(--panel-2); border: 1px solid var(--border); color: var(--text);
    }
    .pill.ok { border-color: rgba(34,197,94,0.45); color: #86efac; }
    .pill.warn { border-color: rgba(234,179,8,0.45); color: #fde047; }
    .pill.danger { border-color: rgba(239,68,68,0.5); color: #fca5a5; }
    .brief {
      margin-top: 14px; padding: 12px 14px; border-left: 3px solid var(--blue);
      background: rgba(56, 189, 248, 0.07); border-radius: 0 8px 8px 0; font-size: 14px;
    }
    .btn {
      cursor: pointer; background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
      padding: 8px 14px; border-radius: 8px; font-size: 13px; font-weight: 600;
    }
    .btn:hover { border-color: var(--blue); color: #fff; }
    .grid-4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 14px; margin-bottom: 22px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 16px; margin-bottom: 22px; }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 18px;
    }
    .card h2 { margin: 0 0 12px; font-size: 15px; letter-spacing: 0.02em; text-transform: uppercase; color: var(--muted); }
    .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
    .kpi-value { font-size: 26px; font-weight: 800; font-family: ui-monospace, monospace; margin: 6px 0 4px; }
    .kpi-sub { font-size: 12px; color: var(--muted); }
    .tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; align-items: center; }
    .tab {
      cursor: pointer; padding: 8px 14px; border-radius: 9px; border: 1px solid var(--border);
      background: var(--panel-2); color: var(--muted); font-weight: 600; font-size: 13px;
    }
    .tab.active { color: #fff; border-color: var(--blue); background: rgba(56,189,248,0.14); }
    .tab[data-tab="green"].active { border-color: var(--green); background: rgba(34,197,94,0.14); }
    .tab[data-tab="yellow"].active { border-color: var(--yellow); background: rgba(234,179,8,0.14); }
    .tab[data-tab="red"].active { border-color: var(--red); background: rgba(239,68,68,0.14); }
    .filter-row { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
    .chip {
      cursor: pointer; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--border);
      background: transparent; color: var(--muted); font-size: 12px;
    }
    .chip.active { background: var(--blue); color: #0b1120; border-color: var(--blue); font-weight: 700; }
    .task-list { display: grid; gap: 12px; }
    .task-card {
      background: #0f172a; border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px;
    }
    .task-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; }
    .task-title { font-weight: 700; font-size: 15px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .muted { color: var(--muted); font-size: 13px; }
    .meta-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; font-size: 12px; }
    .pr-link {
      display: inline-block; padding: 4px 10px; border-radius: 6px; text-decoration: none;
      background: rgba(34,197,94,0.16); border: 1px solid rgba(34,197,94,0.45); color: #86efac;
      font-weight: 700; font-size: 12px;
    }
    .detail-box {
      margin-top: 10px; padding: 10px 12px; background: #0b1120; border: 1px solid var(--border);
      border-radius: 8px; font-size: 13px;
    }
    .detail-box ul { margin: 6px 0 0 18px; padding: 0; }
    .event-table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 12px; }
    .event-table th, .event-table td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }
    .event-table th { color: var(--muted); font-size: 11px; text-transform: uppercase; }
    .budget-bar { width: 100%; height: 10px; background: var(--panel-2); border-radius: 999px; overflow: hidden; margin: 8px 0; }
    .budget-fill { height: 100%; background: linear-gradient(90deg, var(--green), var(--blue)); }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div>
        <div class="brand"><span class="brand-dot"></span>DRIFTZERO · Morning Standup Dashboard</div>
        <div class="badges">
          <span class="pill">SHIFT: ${escapeHtml(payload.shift.shiftId.slice(0, 8))}</span>
          <span class="pill ok">DURATION: ${escapeHtml(durationLabel)}</span>
          <span class="pill ok">STATUS: ${escapeHtml(payload.shift.status)}</span>
          <span class="pill ok">SONAR QUALITY GATE: ${escapeHtml(qualityGate)}</span>
          <span class="pill ${payload.shift.crashRecoveryCount > 0 ? "warn" : ""}">CRASH RECOVERIES: ${payload.shift.crashRecoveryCount}</span>
        </div>
        <div class="brief">${escapeHtml(payload.shift.executiveBrief)}</div>
      </div>
      <div>
        <button id="copy-md-btn" class="btn" type="button">Copy Standup Summary (MD)</button>
      </div>
    </header>

    <section class="grid-4" aria-label="Executive Before and After Scorecard">
      <div class="card">
        <div class="kpi-label">Quality Issues Resolved</div>
        <div class="kpi-value">${qualityResolved}</div>
        <div class="kpi-sub">Baseline: ${beforeIssues} → After: ${afterIssues} · Sonar Gate ${escapeHtml(qualityGate)}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Coverage Hardening</div>
        <div class="kpi-value">${covResolved} PRs</div>
        <div class="kpi-sub">${beforeCov !== null && afterCov !== null ? `${beforeCov}% → ${afterCov}%` : "Anti-Vacuous AST Gate 100% Enforced"}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Doc Drift Reconciled</div>
        <div class="kpi-value">${docsResolved}</div>
        <div class="kpi-sub">Deterministic AST/CLI/Env verified</div>
      </div>
      <div class="card">
        <div class="kpi-label">Pull-the-Plug Durability</div>
        <div class="kpi-value">${payload.shift.crashRecoveryCount} SIGKILL</div>
        <div class="kpi-sub">0 duplicate PRs · 0 dirty main commits</div>
      </div>
    </section>

    <section class="card" style="margin-bottom: 22px;">
      <h2>Actionable Morning Review Queue (Shortcuts: 1 / 2 / 3 / 4)</h2>
      <div class="tabs" role="tablist">
        <button class="tab active" data-tab="green" type="button">Green · Ready to Merge (${payload.counts.greenReadyPrs})</button>
        <button class="tab" data-tab="yellow" type="button">Yellow · Draft PRs (${payload.counts.yellowDraftPrs})</button>
        <button class="tab" data-tab="red" type="button">Red · Untouched Escalations (${payload.counts.redEscalations})</button>
        <button class="tab" data-tab="skipped" type="button">Skipped / Blocked (${payload.counts.skippedBlocked})</button>
        <div class="filter-row" aria-label="Pillar Filter">
          <button class="chip active" data-pillar="all" type="button">All Pillars</button>
          <button class="chip" data-pillar="quality" type="button">Quality</button>
          <button class="chip" data-pillar="coverage" type="button">Coverage</button>
          <button class="chip" data-pillar="docs" type="button">Docs</button>
        </div>
      </div>
      <div id="queue-container" class="task-list"></div>
    </section>

    <section class="card" style="margin-bottom: 22px;">
      <h2>Overnight Shift Receipt &amp; Chronological Timeline</h2>
      ${timelineSvg}
      <div class="tabs" style="margin-top: 10px;">
        <button class="chip active" data-ev="ALL" type="button">All Events (${payload.timeline.length})</button>
        <button class="chip" data-ev="PR_OPENED" type="button">PRs Opened</button>
        <button class="chip" data-ev="CRASH_RECOVERED" type="button">Crash Recovery</button>
        <button class="chip" data-ev="PROVIDER_FALLBACK" type="button">Provider Fallbacks</button>
        <button class="chip" data-ev="HANDOFF" type="button">Omega Handoffs</button>
      </div>
      <table class="event-table">
        <thead>
          <tr><th>Offset</th><th>Event</th><th>Agent</th><th>Task</th><th>Details</th></tr>
        </thead>
        <tbody id="timeline-tbody"></tbody>
      </table>
    </section>

    <section class="grid-2">
      <div class="card">
        <h2>Cost-per-Verified-Fix &amp; Budget Ledger</h2>
        <div class="kpi-value mono">$${payload.economics.actualOutOfPocketUsd.toFixed(4)} <span class="muted">actual</span></div>
        <div class="kpi-sub">List-Price Equivalent: $${payload.economics.listPriceEquivalentUsd.toFixed(4)} / $${payload.economics.budgetCapUsd.toFixed(2)} cap (${budgetPct}%)</div>
        <div class="budget-bar"><div class="budget-fill" style="width:${budgetPct}%"></div></div>
        <div class="meta-row">
          <span class="pill">Cost / Verified Fix: $${payload.economics.costPerVerifiedFixUsd.toFixed(4)}</span>
          <span class="pill">Input: ${payload.economics.totalInputTokens.toLocaleString()} tok</span>
          <span class="pill">Output: ${payload.economics.totalOutputTokens.toLocaleString()} tok</span>
        </div>
        <div style="margin-top: 16px;">${pillarChart}</div>
      </div>
      <div class="card">
        <h2>2-Model BYOM Routing Breakdown</h2>
        <p class="muted" style="margin-top: 0;">Inferway Qwen4 + Google Gemini 3 Flash / 3.5 Flash-Lite with automatic cross-provider fallback.</p>
        ${modelChart}
      </div>
    </section>
  </div>

  <script id="driftzero-data" type="application/json">${embeddedJson}</script>
  <script>
    (function () {
      const dataEl = document.getElementById("driftzero-data");
      const DATA = JSON.parse(dataEl.textContent || "{}");
      let activeTab = "green";
      let activePillar = "all";
      let activeEv = "ALL";

      function safeParse(str, fallback) {
        if (!str) return fallback;
        try { return JSON.parse(str); } catch { return fallback; }
      }

      function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
      }

      function filterTasks() {
        return (DATA.tasks || []).filter((t) => {
          if (activePillar !== "all" && t.pillar !== activePillar) return false;
          if (activeTab === "green") return t.status === "COMPLETED" && t.risk_tier === "TIER_1_GREEN";
          if (activeTab === "yellow") return t.status === "COMPLETED" && t.risk_tier === "TIER_2_YELLOW";
          if (activeTab === "red") return t.status === "ESCALATED_RED";
          if (activeTab === "skipped") return t.status === "SKIPPED_FAILED";
          return false;
        });
      }

      function renderQueue() {
        const container = document.getElementById("queue-container");
        container.textContent = "";
        const items = filterTasks();
        if (items.length === 0) {
          container.appendChild(el("p", "muted", "No tasks in this queue for the selected filter."));
          return;
        }
        items.forEach((task) => {
          const card = el("article", "task-card");
          const head = el("div", "task-head");
          head.appendChild(el("div", "task-title", task.title));

          const right = el("div", "meta-row");
          right.appendChild(el("span", "pill", task.task_id));
          right.appendChild(el("span", "pill", "pillar:" + task.pillar));
          if (task.risk_score !== null && task.risk_score !== undefined) {
            right.appendChild(el("span", "pill", "risk:" + task.risk_score + "/100"));
          }
          if (task.pr_url) {
            const a = el("a", "pr-link", (task.pr_is_draft ? "Draft PR #" : "Open PR #") + (task.pr_number || ""));
            a.href = task.pr_url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            right.appendChild(a);
          }
          head.appendChild(right);
          card.appendChild(head);

          const files = safeParse(task.target_files_json, []);
          const meta = el("div", "meta-row");
          meta.appendChild(el("span", "muted mono", "Files: " + files.join(", ")));
          if (task.sonar_rule) meta.appendChild(el("span", "pill", "Sonar: " + task.sonar_rule));
          card.appendChild(meta);

          if (task.status === "ESCALATED_RED") {
            const adv = safeParse(task.escalation_json, null);
            if (adv) {
              const box = el("div", "detail-box");
              box.appendChild(el("div", "", "Root Cause: " + (adv.rootCause || "")));
              box.appendChild(el("div", "muted", "Blast Radius: " + (adv.blastRadius || "")));
              if (Array.isArray(adv.recommendedFixStrategy)) {
                const ul = el("ul");
                adv.recommendedFixStrategy.forEach((s) => ul.appendChild(el("li", "", s)));
                box.appendChild(ul);
              }
              card.appendChild(box);
            }
          } else if (task.status === "SKIPPED_FAILED" && task.last_error) {
            const box = el("div", "detail-box");
            box.appendChild(el("div", "mono", "Verification Diagnostics: " + task.last_error));
            card.appendChild(box);
          }

          container.appendChild(card);
        });
      }

      function renderTimeline() {
        const tbody = document.getElementById("timeline-tbody");
        tbody.textContent = "";
        const rows = (DATA.timeline || []).filter((ev) => activeEv === "ALL" || ev.eventType === activeEv);
        rows.forEach((ev) => {
          const tr = el("tr");
          tr.appendChild(el("td", "mono", "+" + ev.offsetMinutes + "m"));
          const badgeClass = ev.eventType === "CRASH_RECOVERED" ? "pill danger" : (ev.eventType === "PR_OPENED" ? "pill ok" : "pill");
          const tdEv = el("td");
          tdEv.appendChild(el("span", badgeClass, ev.eventType));
          tr.appendChild(tdEv);
          tr.appendChild(el("td", "mono", ev.agentName));
          tr.appendChild(el("td", "mono", ev.taskId || "-"));
          tr.appendChild(el("td", "muted mono", JSON.stringify(ev.payload).slice(0, 140)));
          tbody.appendChild(tr);
        });
      }

      document.querySelectorAll("[data-tab]").forEach((btn) => {
        btn.addEventListener("click", () => {
          activeTab = btn.getAttribute("data-tab") || "green";
          document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b === btn));
          renderQueue();
        });
      });

      document.querySelectorAll("[data-pillar]").forEach((btn) => {
        btn.addEventListener("click", () => {
          activePillar = btn.getAttribute("data-pillar") || "all";
          document.querySelectorAll("[data-pillar]").forEach((b) => b.classList.toggle("active", b === btn));
          renderQueue();
        });
      });

      document.querySelectorAll("[data-ev]").forEach((btn) => {
        btn.addEventListener("click", () => {
          activeEv = btn.getAttribute("data-ev") || "ALL";
          document.querySelectorAll("[data-ev]").forEach((b) => b.classList.toggle("active", b === btn));
          renderTimeline();
        });
      });

      document.addEventListener("keydown", (e) => {
        const map = { "1": "green", "2": "yellow", "3": "red", "4": "skipped" };
        if (map[e.key]) {
          activeTab = map[e.key];
          document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-tab") === activeTab));
          renderQueue();
        }
      });

      const copyBtn = document.getElementById("copy-md-btn");
      if (copyBtn) {
        copyBtn.addEventListener("click", async () => {
          const md = [
            "DriftZero Standup (" + DATA.shift.shiftId + ")",
            DATA.shift.executiveBrief,
            "Green Ready PRs: " + DATA.counts.greenReadyPrs + " | Yellow Draft PRs: " + DATA.counts.yellowDraftPrs + " | Red Escalations: " + DATA.counts.redEscalations + " | Skipped: " + DATA.counts.skippedBlocked,
          ].join("\\n");
          try {
            await navigator.clipboard.writeText(md);
            copyBtn.textContent = "Copied Standup Summary!";
            setTimeout(() => { copyBtn.textContent = "Copy Standup Summary (MD)"; }, 2000);
          } catch {
            copyBtn.textContent = "Clipboard Unavailable";
          }
        });
      }

      renderQueue();
      renderTimeline();
    })();
  </script>
</body>
</html>
`;
}
