import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { setMock } from "../api.ts";
import {
  type DevSettings,
  loadSettings,
  mockBackend,
  SCENARIOS,
  type Scenario,
  saveSettings,
} from "./mock.ts";

// Development only: a floating toolbar, in the manner of Astro's and Next's, that fills the
// dashboard with mock data. Mock mode puts an in-memory backend behind call(), so every view reads
// through the same TanStack Query cache as it does against the worker. ` (backtick) opens it.

let settings = loadSettings();
const listeners = new Set<() => void>();
const backend = mockBackend(
  () => settings,
  () => update({ failNext: false }),
);

function update(change: Partial<DevSettings>) {
  settings = { ...settings, ...change };
  saveSettings(settings);
  setMock(settings.mode === "mock" ? backend.call.bind(backend) : null);
  for (const l of listeners) l();
}

/** Called before the app renders, so the first queries already go to the chosen backend. */
export function install(): void {
  setMock(settings.mode === "mock" ? backend.call.bind(backend) : null);
}

function useSettings(): DevSettings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => settings,
  );
}

const CSS = `
.devbar { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 1000;
  font: 13px/1.4 ui-sans-serif, system-ui, sans-serif; color: #e6e8eb; }
.devbar * { box-sizing: border-box; }
.devbar-pill { display: flex; align-items: center; gap: 2px; padding: 4px; border-radius: 999px;
  background: #16181d; border: 1px solid #2c3038; box-shadow: 0 6px 24px rgba(0,0,0,.35); }
.devbar-pill button { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 12px; border-radius: 999px; color: #c4c9d1; white-space: nowrap; }
.devbar-pill button:hover, .devbar-pill button[aria-expanded="true"] { background: #262a32; color: #fff; }
.devbar-pill button:focus-visible { outline: 2px solid #8b7cf6; }
.devbar-dot { width: 7px; height: 7px; border-radius: 50%; background: #6b7280; }
.devbar-dot.mock { background: #8b7cf6; box-shadow: 0 0 0 3px rgba(139,124,246,.25); }
.devbar-logo { font-family: ui-monospace, Menlo, monospace; font-weight: 700; letter-spacing: .04em; color: #8b7cf6; }
.devbar-card { position: absolute; bottom: calc(100% + 10px); left: 50%; transform: translateX(-50%);
  width: min(340px, calc(100vw - 32px)); padding: 14px; border-radius: 12px; background: #16181d;
  border: 1px solid #2c3038; box-shadow: 0 12px 40px rgba(0,0,0,.45); display: grid; gap: 12px; }
.devbar-card h2 { margin: 0; font-size: 13px; font-weight: 600; color: #fff; display: flex; justify-content: space-between; }
.devbar-card h2 span { color: #7d8590; font-weight: 400; }
.devbar-group { display: grid; gap: 6px; }
.devbar-label { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #7d8590; }
.devbar-seg { display: flex; background: #0e1014; border: 1px solid #2c3038; border-radius: 8px; padding: 2px; }
.devbar-seg button { all: unset; flex: 1; text-align: center; padding: 4px 8px; border-radius: 6px; cursor: pointer; color: #c4c9d1; }
.devbar-seg button[aria-pressed="true"] { background: #2a2f39; color: #fff; }
.devbar-opt { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; cursor: pointer; }
.devbar-opt:hover { background: #20242b; }
.devbar-opt input { accent-color: #8b7cf6; margin: 0; }
.devbar-opt.off { opacity: .45; cursor: default; }
.devbar-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.devbar select { background: #0e1014; color: #e6e8eb; border: 1px solid #2c3038; border-radius: 6px; padding: 3px 6px; font: inherit; }
.devbar-reset { all: unset; cursor: pointer; text-align: center; padding: 6px; border-radius: 8px; border: 1px solid #2c3038; color: #c4c9d1; }
.devbar-reset:hover { background: #20242b; color: #fff; }
.devbar kbd { font-family: ui-monospace, Menlo, monospace; font-size: 11px; border: 1px solid #3a3f49; border-radius: 4px; padding: 0 4px; color: #9aa1ab; }
`;

export default function DevPanel() {
  const s = useSettings();
  const [open, setOpen] = useState(false);
  const queries = useQueryClient();
  const mock = s.mode === "mock";

  // Every change of data reads afresh: what is cached came from the other backend.
  const change = (c: Partial<DevSettings>) => {
    update(c);
    if ("mode" in c || "scenario" in c) void queries.resetQueries();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "`") setOpen((o) => !o);
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="devbar">
      <style>{CSS}</style>
      {open && (
        <div className="devbar-card" role="dialog" aria-label="Dev data">
          <h2>
            Dev data <span>development builds only</span>
          </h2>
          <div className="devbar-group">
            <span className="devbar-label">Data</span>
            <div className="devbar-seg">
              {(["live", "mock"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={s.mode === m}
                  onClick={() => change({ mode: m })}
                >
                  {m === "live" ? "Live (worker)" : "Mock"}
                </button>
              ))}
            </div>
          </div>
          <div className="devbar-group">
            <span className="devbar-label">Scenario</span>
            {(Object.keys(SCENARIOS) as Scenario[]).map((k) => (
              <label key={k} className={`devbar-opt${mock ? "" : " off"}`}>
                <input
                  type="radio"
                  name="devbar-scenario"
                  disabled={!mock}
                  checked={s.scenario === k}
                  onChange={() => change({ scenario: k })}
                />
                {SCENARIOS[k]}
              </label>
            ))}
          </div>
          <div className="devbar-row">
            <span className="devbar-label">Delay</span>
            <select
              value={s.delayMs}
              disabled={!mock}
              onChange={(e) => change({ delayMs: Number(e.target.value) })}
            >
              {[0, 300, 1000, 3000].map((ms) => (
                <option key={ms} value={ms}>
                  {ms} ms
                </option>
              ))}
            </select>
          </div>
          <label className={`devbar-opt${mock ? "" : " off"}`}>
            <input
              type="checkbox"
              disabled={!mock}
              checked={s.failNext}
              onChange={(e) => change({ failNext: e.target.checked })}
            />
            Fail the next command
          </label>
          <button
            type="button"
            className="devbar-reset"
            disabled={!mock}
            onClick={() => {
              backend.reset();
              void queries.resetQueries();
            }}
          >
            Reset mock data
          </button>
        </div>
      )}
      <div className="devbar-pill">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          title="Dev data (`)"
        >
          <span className="devbar-logo">DEV</span>
          <span className={`devbar-dot${mock ? " mock" : ""}`} />
          {mock ? `Mock · ${SCENARIOS[s.scenario].split(" (")[0]}` : "Live"}
          <kbd>`</kbd>
        </button>
      </div>
    </div>
  );
}
