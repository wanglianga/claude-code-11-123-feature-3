import { useEffect, useMemo, useRef, useState } from 'react';
import type { StoryProject, StoryState } from '../core/types';
import { initialState } from '../core/engine';
import { previewTimedScene, orderedEvents, type TimedPreviewResult } from '../core/timeline';
import { contentHash } from '../core/hash';
import { conditionToText } from '../core/condition';
import { effectToTexts } from '../core/engine';

interface Props {
  project: StoryProject;
  /** 修改某个定时事件的期限等，用于演示“修改期限后旧预演失效” */
  onChange: (next: StoryProject) => void;
  onPlayAt: (sceneId: string, atMs: number, generationSeed: number) => void;
}

/**
 * 限时场景预演：针对作者选定的进入状态、一个场景和有限时长，
 * 列出每个离场选择在哪些整数毫秒能合法执行，以及效果会到达哪个场景。
 * 它不宣称证明后续全篇可通关。
 */
export default function RehearsalView({ project, onChange, onPlayAt }: Props) {
  const timedScenes = useMemo(() => project.scenes.filter((s) => s.timing), [project]);
  const [sceneId, setSceneId] = useState<string>(timedScenes[0]?.id ?? '');
  const [horizon, setHorizon] = useState(160);
  const [entryOverrides, setEntryOverrides] = useState<Record<string, number>>({});
  const [entryFlags, setEntryFlags] = useState<Record<string, boolean>>({});
  const [result, setResult] = useState<TimedPreviewResult | null>(null);
  const [ranHash, setRanHash] = useState<string | null>(null);
  const [staleNote, setStaleNote] = useState<string | null>(null);
  const mountedSceneHash = useRef<string | null>(null);

  const currentHash = contentHash(project);
  const stale = ranHash !== null && ranHash !== currentHash;
  const scene = timedScenes.find((s) => s.id === sceneId) ?? timedScenes[0] ?? null;
  const effectiveSceneId = scene?.id ?? '';

  // 场景修订（包括改期限/条件）→ 旧预演立刻失效
  const sceneHash = useMemo(() => {
    const s = project.scenes.find((x) => x.id === effectiveSceneId);
    return s ? contentHash(s) : '';
  }, [project, effectiveSceneId]);
  useEffect(() => {
    if (result && mountedSceneHash.current && mountedSceneHash.current !== sceneHash) {
      setStaleNote('场景在该次预演之后被修改（期限/条件/事件），下方结果已失效，请重新运行预演。');
    }
  }, [sceneHash, result]);

  const buildEntry = (sceneIdToUse: string): StoryState => {
    const base = initialState(project);
    base.sceneId = sceneIdToUse;
    project.items.forEach((item) => {
      if (entryOverrides[item.id] !== undefined) base.inventory[item.id] = entryOverrides[item.id];
    });
    base.flags = project.flags
      .map((f) => f.id)
      .filter((id) => (entryFlags[id] !== undefined ? entryFlags[id] : project.initialFlags.includes(id)))
      .sort();
    return base;
  };

  const run = () => {
    if (!scene) return;
    const entry = buildEntry(scene.id);
    const r = previewTimedScene({ project, sceneId: scene.id, entryState: entry, horizon: Math.max(0, Math.floor(horizon)) });
    setResult(r);
    setRanHash(contentHash(project));
    setStaleNote(null);
    mountedSceneHash.current = sceneHash;
  };

  const patchEventAt = (eventId: string, at: number) => {
    onChange({
      ...project,
      scenes: project.scenes.map((s) => {
        if (s.id !== sceneId || !s.timing) return s;
        return {
          ...s,
          timing: {
            ...s.timing,
            events: s.timing.events.map((e) => (e.id === eventId ? { ...e, at } : e)),
          },
        };
      }),
      updatedAt: new Date().toISOString(),
    });
  };

  if (timedScenes.length === 0) {
    return (
      <div className="full-height">
        <div className="card">
          <h3>限时场景预演</h3>
          <p className="muted">当前工程还没有限时场景。在「编辑 · 场景与选择」里勾选「限时场景」并登记定时事件后即可预演。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="workspace">
      <div className="side-stack">
        <div className="card">
          <h3>预演配置</h3>
          <div className="stack">
            <div>
              <label>限时场景</label>
              <select value={effectiveSceneId} onChange={(e) => setSceneId(e.target.value)} aria-label="限时场景">
                {timedScenes.map((s) => (
                  <option key={s.id} value={s.id}>{s.title || s.id}</option>
                ))}
              </select>
            </div>
            <div>
              <label>预演时长（逻辑毫秒，覆盖 [0, 时长)）</label>
              <input type="number" min={0} value={horizon} onChange={(e) => setHorizon(Number(e.target.value))} aria-label="预演时长" />
            </div>
            <div>
              <label>进入状态 · 物品（留空用工程初值）</label>
              {project.items.map((item) => (
                <div className="row" key={item.id} style={{ marginBottom: 6 }}>
                  <span className="fixed" style={{ flex: 2 }}>{item.name}（0~{item.max}）</span>
                  <input
                    className="fixed"
                    style={{ width: 100 }}
                    type="number"
                    placeholder={String(project.initialInventory[item.id] ?? 0)}
                    value={entryOverrides[item.id] ?? ''}
                    aria-label={`进入物品-${item.name}`}
                    onChange={(e) =>
                      setEntryOverrides({
                        ...entryOverrides,
                        [item.id]: e.target.value === '' ? undefined! : Number(e.target.value),
                      })
                    }
                  />
                </div>
              ))}
            </div>
            <div>
              <label>进入状态 · 标记</label>
              {project.flags.map((f) => (
                <label key={f.id} style={{ display: 'flex', alignItems: 'center', marginBottom: 4, color: 'var(--text)' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto', marginRight: 6 }}
                    checked={entryFlags[f.id] ?? project.initialFlags.includes(f.id)}
                    onChange={(e) => setEntryFlags({ ...entryFlags, [f.id]: e.target.checked })}
                  />
                  {f.name}
                </label>
              ))}
              {project.flags.length === 0 && <span className="muted">无标记</span>}
            </div>
            <button className="primary" onClick={run}>运行预演</button>
            <p className="muted">
              预演只检查「作者选定的进入状态 + 本场景 + 有限时长」内每个离场选择的可执行窗口，<strong>不宣称证明后续全篇可通关</strong>。
            </p>
          </div>
        </div>

        {scene && (
          <div className="card">
            <h3>本场景定时事件（{scene.timing?.events.length ?? 0}）</h3>
            <p className="muted">同一时刻先按优先级（小者先）、再按稳定事件号（小者先）处理；每项事件在前项执行后的状态上判条件。可直接改期限后再预演。</p>
            {orderedEvents(scene).map((e) => (
              <div className="choice-item" key={e.id} style={{ marginBottom: 8 }}>
                <div className="flex-between">
                  <strong>#{e.seq} · {e.text}</strong>
                  <span className="pill info">优先级 {e.priority}</span>
                </div>
                <div className="row" style={{ marginTop: 4 }}>
                  <span className="fixed muted">期限(ms)</span>
                  <input
                    className="fixed"
                    style={{ width: 100 }}
                    type="number"
                    min={1}
                    value={e.at}
                    aria-label={`事件期限-${e.id}`}
                    onChange={(ev) => patchEventAt(e.id, Number(ev.target.value))}
                  />
                </div>
                <div className="muted">条件：{conditionToText(e.condition)}</div>
                <div className="muted">
                  效果：{effectToTexts(project, e.effects).join('；') || '无'}
                </div>
              </div>
            ))}
            {(!scene.timing || scene.timing.events.length === 0) && <p className="muted">本场景暂无定时事件。</p>}
          </div>
        )}
      </div>

      <div className="full-height" style={{ flex: 1 }}>
        {!result && (
          <div className="card">
            <h3>预演结果</h3>
            <p className="muted">运行后会列出每个离场选择的整数毫秒可执行窗口、效果到达的场景，以及逐毫秒/区间法两种组织的对照。</p>
          </div>
        )}
        {result && (
          <div className="stack">
            {stale && (
              <div className="issue warning">
                {staleNote ?? '工程在该次预演之后被修改，结果已过期，请重新运行。'}
              </div>
            )}
            <div className="card">
              <div className="flex-between">
                <h3 style={{ margin: 0 }}>预演 · {result.sceneTitle}</h3>
                <span className={`pill ${result.methodsAgree ? 'ok' : 'err'}`}>
                  {result.methodsAgree ? '两种方法窗口一致' : '两种方法窗口不一致（请检查）'}
                </span>
              </div>
              <table className="stats">
                <tbody>
                  <tr><th>预演时长</th><td>{result.horizon} ms（逐毫秒检查 {result.perMsChecked} 个时点）</td></tr>
                  <tr><th>区间法分段</th><td>{result.segmentCount} 段 · 边界 {result.boundaries.join('、')}</td></tr>
                  <tr><th>事件执行 / 跳过</th><td>{result.eventsExecuted} 次执行 · {result.skippedEventIds.length} 次跳过</td></tr>
                </tbody>
              </table>
              <p className="muted" style={{ marginTop: 6 }}>
                说明：区间法只在边界推进并求一次选择资格，保留同刻先后与不相连窗口；这里同时用逐毫秒方法逐点核对，两者必须一致。
              </p>
            </div>

            {result.choices.map((c) => (
              <div className="card" key={c.choiceId}>
                <div className="flex-between">
                  <strong data-testid={`choice-${c.choiceId}`}>{c.choiceId} · {c.choiceText}</strong>
                  <span className="pill info">前往：{c.targetTitle}</span>
                </div>
                <div className="muted">开放区间 [{c.openAt}, {c.closeAt})</div>
                <div style={{ marginTop: 6 }}>
                  {c.ranges.length === 0 ? (
                    <span className="pill err">在 [0, {result.horizon}) 内没有任何可执行时刻</span>
                  ) : (
                    c.ranges.map((r) => (
                      <span key={`${r.start}-${r.end}`} className="pill ok" style={{ marginRight: 6 }} data-testid={`range-${c.choiceId}`}>
                        可执行 [{r.start}, {r.end})
                      </span>
                    ))
                  )}
                </div>
                {c.blocked.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    <label>不可选区间与原因</label>
                    {c.blocked.map((b) => (
                      <div key={`${b.start}-${b.end}`} className="muted">
                        [{b.start}, {b.end}) · {b.kind} · {b.message}
                      </div>
                    ))}
                  </div>
                )}
                <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                  {c.ranges.map((r) => (
                    <button
                      key={`play-${r.start}`}
                      className="small-btn primary"
                      onClick={() => onPlayAt(sceneId, r.start, r.start + 1)}
                    >
                      从 {r.start}ms 启动试玩
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
