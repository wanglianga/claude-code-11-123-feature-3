import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  PlayStep,
  RouteStep,
  SaveSlot,
  StorySnapshot,
  StoryState,
  TimedRuntimeState,
} from '../core/types';
import {
  applyChoice,
  availableChoices,
  buildContext,
  choiceBlockReasonAt,
  choiceWindow,
  getScene,
  initialState,
  sceneTiming,
} from '../core/engine';
import { conditionToText } from '../core/condition';
import { createSave, verifySaveBinding } from '../core/transfer';
import {
  advanceTimedRuntime,
  enterTimedScene,
  jumpToMoment,
  orderedEvents,
} from '../core/timeline';
import { deleteSave, listSavesOfSnapshot, putSave } from '../db/storage';
import { useToast } from '../state/toast';

interface ReplayPayload {
  snapshotId: string;
  route: RouteStep[];
}

export interface StartTimedPayload {
  snapshotId: string;
  sceneId: string;
  atMs: number;
  /** 每次启动递增，确保同样的参数也会重新触发 */
  nonce: number;
}

interface Props {
  snapshots: StorySnapshot[];
  projectId: string;
  activeSnapshot: StorySnapshot | null;
  replay: ReplayPayload | null;
  startTimed: StartTimedPayload | null;
  onSelectSnapshot: (snapshotId: string) => void;
  onClearReplay: () => void;
}

export default function PlayerView({
  snapshots,
  projectId,
  activeSnapshot,
  replay,
  startTimed,
  onSelectSnapshot,
  onClearReplay,
}: Props) {
  const toast = useToast();
  const mine = snapshots.filter((s) => s.projectId === projectId);
  const [state, setState] = useState<StoryState | null>(null);
  const [history, setHistory] = useState<PlayStep[]>([]);
  const [saves, setSaves] = useState<SaveSlot[]>([]);
  const [replayIndex, setReplayIndex] = useState<number | null>(null);
  const [timed, setTimed] = useState<TimedRuntimeState | null>(null);
  const [autoRun, setAutoRun] = useState(false);
  const genRef = useRef(0);
  const lastStartNonce = useRef<number | null>(null);

  const project = activeSnapshot?.project ?? null;

  // 切换快照或进入回放时重置玩家状态；玩家全程跑在快照上，与草稿隔离
  useEffect(() => {
    if (activeSnapshot) {
      setState(initialState(activeSnapshot.project));
      setHistory([]);
      setTimed(null);
      setAutoRun(false);
      setReplayIndex(replay ? 0 : null);
    } else {
      setState(null);
      setTimed(null);
      setReplayIndex(null);
    }
  }, [activeSnapshot?.snapshotId, replay]);

  useEffect(() => {
    if (activeSnapshot) {
      listSavesOfSnapshot(activeSnapshot.snapshotId).then(setSaves).catch(() => undefined);
    } else {
      setSaves([]);
    }
  }, [activeSnapshot?.snapshotId]);

  // 从预演窗口点击“从 Xms 启动试玩”：直接进入该限时场景并把时钟停在 Xms
  useEffect(() => {
    if (!startTimed || !project) return;
    if (lastStartNonce.current === startTimed.nonce) return;
    if (activeSnapshot?.snapshotId !== startTimed.snapshotId) return;
    const scene = getScene(project, startTimed.sceneId);
    if (!scene || !sceneTiming(scene)) return;
    lastStartNonce.current = startTimed.nonce;
    const entry = initialState(project);
    entry.sceneId = scene.id;
    const gen = genRef.current++;
    const jumped = jumpToMoment(project, scene, entry, startTimed.atMs, gen);
    if (!jumped) return;
    setState(jumped.state);
    setTimed(jumped.rt);
    setHistory([]);
    setReplayIndex(null);
    setAutoRun(false);
    toast(`已从 ${startTimed.atMs}ms 启动限时场景试玩`, 'ok');
  }, [startTimed, activeSnapshot?.snapshotId, project, toast]);

  const scene = useMemo(
    () => (project && state ? getScene(project, state.sceneId) : null),
    [project, state],
  );

  // 自动推进：开启且未暂停时，每 120ms 让逻辑时钟走 10ms（走不动时自动关掉）
  const tickRef = useRef<() => void>(() => undefined);
  tickRef.current = () => {
    if (!project || !scene) return;
    setTimed((cur) => {
      if (!cur || cur.paused || cur.elapsed >= cur.duration) {
        setAutoRun(false);
        return cur;
      }
      const out = advanceTimedRuntime(
        project,
        scene,
        state!,
        cur,
        cur.elapsed + 10,
        cur.generation,
        buildContext(project),
      );
      if (!out) {
        setAutoRun(false);
        return cur;
      }
      setState(out.state);
      if (out.rt.elapsed >= out.rt.duration) setAutoRun(false);
      return out.rt;
    });
  };
  useEffect(() => {
    if (!autoRun) return;
    const id = window.setInterval(() => tickRef.current(), 120);
    return () => window.clearInterval(id);
  }, [autoRun]);

  if (mine.length === 0) {
    return (
      <div className="player-center">
        <div className="card">
          <h3>还没有可玩的发布作品</h3>
          <p className="muted">请先在「发布与作品」页通过校验并发布一个不可变快照。玩家只能进入快照，不能直接玩草稿。</p>
        </div>
      </div>
    );
  }

  if (!activeSnapshot || !project || !state || !scene) {
    return (
      <div className="player-center">
        <div className="card">
          <h3>选择要进入的作品快照</h3>
          {mine.map((s) => (
            <div key={s.snapshotId} className="flex-between" style={{ padding: '8px 0' }}>
              <span>{s.title} · v{s.version}</span>
              <button className="small-btn primary" onClick={() => onSelectSnapshot(s.snapshotId)}>进入</button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const ctx = buildContext(project);
  const timing = sceneTiming(scene);
  const inReplay = replay !== null && replayIndex !== null;

  const commitState = (next: StoryState) => {
    const nextScene = getScene(project, next.sceneId);
    if (nextScene && sceneTiming(nextScene)) {
      const gen = genRef.current++;
      setTimed(enterTimedScene(nextScene, gen));
    } else {
      setTimed(null);
    }
    setState(next);
  };

  const settleTimed = (out: ReturnType<typeof advanceTimedRuntime>) => {
    if (!out) {
      toast('检测到过期代次的定时回调，已忽略（不会影响当前场景）', 'err');
      return false;
    }
    if (out.executed.length > 0) {
      const names = out.executed
        .map((id) => orderedEvents(scene).find((e) => e.id === id)?.text ?? id)
        .join('；');
      toast(`逻辑时钟推进：执行了 ${names}`, 'ok');
    }
    if (out.skipped.length > 0) {
      toast(`跳过 ${out.skipped.length} 个条件不成立/非法的定时事件`, 'info');
    }
    setTimed(out.rt);
    setState(out.state);
    return true;
  };

  const choose = (choiceId: string) => {
    try {
      const atMs = timing && timed ? timed.elapsed : undefined;
      const { state: next, step } = applyChoice(project, state, choiceId, ctx, atMs);
      commitState(next);
      setHistory((h) => [...h, step]);
      if (inReplay) setReplayIndex((i) => (i === null ? null : i + 1));
    } catch (err) {
      toast(`该选择无法执行：${(err as Error).message}`, 'err');
    }
  };

  const advanceBy = (delta: number) => {
    if (!timed || timed.paused) return;
    const out = advanceTimedRuntime(project, scene, state, timed, timed.elapsed + delta, timed.generation, ctx);
    if (out && out.rt.elapsed >= timed.duration) setAutoRun(false);
    settleTimed(out);
  };

  const advanceToEnd = () => {
    if (!timed) return;
    setAutoRun(false);
    settleTimed(
      advanceTimedRuntime(project, scene, state, { ...timed, paused: false }, timed.duration, timed.generation, ctx),
    );
  };

  const togglePause = () => {
    if (!timed) return;
    setTimed({ ...timed, paused: !timed.paused });
    if (!timed.paused) setAutoRun(false);
  };

  const restart = () => {
    setState(initialState(project));
    setTimed(null);
    setHistory([]);
    setAutoRun(false);
    setReplayIndex(replay ? 0 : null);
  };

  const doSave = () => {
    const timedSave = timed
      ? {
          sceneId: timed.sceneId,
          generation: timed.generation,
          elapsed: timed.elapsed,
          duration: timed.duration,
          resolved: [...timed.resolved],
          paused: timed.paused,
        }
      : null;
    const save = createSave(
      activeSnapshot,
      state,
      history,
      `存档 ${new Date().toLocaleString()}`,
      new Date().toISOString(),
      timedSave,
    );
    putSave(save)
      .then(() => listSavesOfSnapshot(activeSnapshot.snapshotId).then(setSaves))
      .then(() => toast('进度已保存，存档绑定当前快照与完整玩家状态（含限时时钟）', 'ok'))
      .catch((e) => toast(`存档失败：${String(e)}`, 'err'));
  };

  const loadSave = (save: SaveSlot) => {
    if (!verifySaveBinding(save, activeSnapshot)) {
      toast('存档与当前快照不匹配（快照 id 或内容哈希不一致），拒绝读取', 'err');
      return;
    }
    setState(structuredClone(save.state));
    setHistory(structuredClone(save.history));
    setReplayIndex(null);
    setAutoRun(false);
    if (save.timed) {
      // 恢复时钟：保留剩余时间、代次与已执行集合，不重新赠送完整倒计时
      const gen = Math.max(genRef.current, save.timed.generation) + 1;
      genRef.current = gen;
      setTimed({
        sceneId: save.timed.sceneId,
        generation: gen,
        elapsed: save.timed.elapsed,
        duration: save.timed.duration,
        resolved: [...save.timed.resolved],
        paused: save.timed.paused,
      });
    } else {
      setTimed(null);
    }
    toast('存档已读取（限时场景保留原剩余时间与已执行集合）', 'ok');
  };

  const removeSave = (saveId: string) => {
    deleteSave(saveId).then(() => listSavesOfSnapshot(activeSnapshot.snapshotId).then(setSaves));
  };

  const replayStep: RouteStep | null =
    inReplay && replayIndex! < replay.route.length ? replay.route[replayIndex!] : null;

  // 当前可用选择：普通场景=条件成立的选项；限时场景=窗口+条件+效果都通过的选项
  const openChoices = timing
    ? scene.choices.filter((c) => choiceBlockReasonAt(project, scene, state, c.id, timed?.elapsed ?? 0, ctx) === null)
    : availableChoices(project, state, ctx);

  const remaining = timed ? timed.duration - timed.elapsed : null;

  return (
    <div className="workspace">
      <div className="player-center" style={{ flex: 1 }}>
        <div className="flex-between">
          <div>
            <strong>{activeSnapshot.title}</strong>
            <span className="muted"> · v{activeSnapshot.version} · 快照 {activeSnapshot.snapshotId.slice(-8)}</span>
          </div>
          <div className="row" style={{ flex: '0 0 auto' }}>
            <select
              className="fixed"
              style={{ width: 200 }}
              value={activeSnapshot.snapshotId}
              onChange={(e) => onSelectSnapshot(e.target.value)}
              aria-label="切换快照"
            >
              {mine.map((s) => (
                <option key={s.snapshotId} value={s.snapshotId}>{s.title} v{s.version}</option>
              ))}
            </select>
            <button className="small-btn" onClick={restart}>重新开始</button>
            <button className="small-btn" onClick={doSave}>保存进度</button>
            {replay && (
              <button className="small-btn danger" onClick={onClearReplay}>退出回放</button>
            )}
          </div>
        </div>

        {inReplay && (
          <div className="card" style={{ background: '#eff6ff' }}>
            <strong>验证路线回放模式</strong>
            <span className="muted"> · 第 {Math.min(replayIndex! + 1, replay.route.length)} / {replay.route.length} 步，按验证出的最少路线逐步播放，每步展示条件与效果。</span>
          </div>
        )}

        <div className="card">
          <div className="flex-between">
            <h3 style={{ margin: 0 }} data-testid="player-scene-title">
              {scene.title}{scene.ending && <span className="pill warn" style={{ marginLeft: 8 }}>结局</span>}
              {timing && <span className="pill err" style={{ marginLeft: 8 }}>限时</span>}
            </h3>
            <span className="muted">已走 {history.length} 步</span>
          </div>
          <p className="scene-text">{scene.text}</p>

          {timing && timed && (
            <div className="card" style={{ background: '#fff7ed', borderColor: '#fed7aa' }} data-testid="timed-clock">
              <div className="flex-between">
                <strong>
                  逻辑时钟 {timed.elapsed} / {timed.duration} ms
                  {timed.paused && <span className="pill warn" style={{ marginLeft: 8 }}>已暂停</span>}
                  {timed.elapsed >= timed.duration && <span className="pill err" style={{ marginLeft: 8 }}>时限已到</span>}
                </strong>
                <span className="mono">剩余 {remaining} ms · 代次 #{timed.generation}</span>
              </div>
              <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                <button className="small-btn" onClick={() => advanceBy(1)} disabled={timed.paused || timed.elapsed >= timed.duration}>+1ms</button>
                <button className="small-btn" onClick={() => advanceBy(10)} disabled={timed.paused || timed.elapsed >= timed.duration}>+10ms</button>
                <button className="small-btn" onClick={() => advanceBy(50)} disabled={timed.paused || timed.elapsed >= timed.duration}>+50ms</button>
                <button className="small-btn primary" onClick={() => advanceBy(40)} disabled={timed.paused || timed.elapsed >= timed.duration} data-testid="advance-40">
                  推进 +40ms
                </button>
                <button className="small-btn" onClick={advanceToEnd} disabled={timed.paused || timed.elapsed >= timed.duration}>跳到末端</button>
                <button className="small-btn" onClick={togglePause} data-testid="pause-toggle">
                  {timed.paused ? '恢复' : '暂停'}
                </button>
                <label className="fixed" style={{ margin: 0, whiteSpace: 'nowrap', color: 'var(--text)' }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto', marginRight: 4 }}
                    checked={autoRun}
                    disabled={timed.paused}
                    onChange={(e) => setAutoRun(e.target.checked)}
                  />
                  自动推进
                </label>
              </div>
              <div className="muted" style={{ marginTop: 6 }}>
                本代次已处理事件：{timed.resolved.length === 0 ? '（无）' : timed.resolved
                  .map((id) => orderedEvents(scene).find((e) => e.id === id)?.text ?? id)
                  .join('；')}
              </div>
            </div>
          )}

          <label>背包</label>
          <div className="bag">
            {project.items.map((item) => (
              <span key={item.id} className="item">
                {item.name}：{state.inventory[item.id] ?? 0} / {item.max}
              </span>
            ))}
            {project.items.length === 0 && <span className="muted">本作品没有物品</span>}
          </div>
          <label style={{ marginTop: 10 }}>标记</label>
          <div className="flags">
            {project.flags.length === 0 && <span className="muted">本作品没有标记</span>}
            {project.flags.map((f) =>
              state.flags.includes(f.id) ? (
                <span key={f.id} className="flag-on" style={{ marginRight: 6 }}>{f.name}：真</span>
              ) : (
                <span key={f.id} className="item" style={{ marginRight: 6 }}>{f.name}：假</span>
              ),
            )}
          </div>
        </div>

        <div className="card">
          <h3>{scene.ending ? '故事到此结束' : '你的选择'}</h3>
          {scene.ending ? (
            <p className="muted">结局场景不再提供可执行选择。可重新开始或读取存档。</p>
          ) : inReplay && replayStep ? (
            <div className="stack">
              <button className="primary choice-btn" onClick={() => choose(replayStep.choiceId)}>
                <span>▶ 回放第 {replayIndex! + 1} 步：{replayStep.choiceText}</span>
                <span className="cond">条件：{replayStep.conditionText ?? '无条件（恒成立）'}</span>
                <span className="cond">效果：{replayStep.effectTexts.length > 0 ? replayStep.effectTexts.join('；') : '无'}</span>
              </button>
              {openChoices.length > 1 && (
                <p className="muted">回放中也可改点其他可选项；继续按上方按钮则保持验证路线。</p>
              )}
            </div>
          ) : (
            <div className="stack">
              {openChoices.length === 0 && <p className="muted">当前状态没有任何条件成立且处于开放窗口内的选项。</p>}
              {openChoices.map((c) => (
                <button key={c.id} className="choice-btn" onClick={() => choose(c.id)} data-testid={`choice-btn-${c.id}`}>
                  <span>{c.text}</span>
                  {timing && (
                    <span className="cond">
                      开放窗口 [{choiceWindow(scene, c).openAt}, {choiceWindow(scene, c).closeAt})
                    </span>
                  )}
                  {c.condition && <span className="cond">条件：{conditionToText(c.condition)}</span>}
                </button>
              ))}
              {timing && scene.choices.some((c) => choiceBlockReasonAt(project, scene, state, c.id, timed?.elapsed ?? 0, ctx) !== null) && (
                <div style={{ marginTop: 6 }}>
                  <label>不可选选择与原因</label>
                  {scene.choices.map((c) => {
                    const why = choiceBlockReasonAt(project, scene, state, c.id, timed?.elapsed ?? 0, ctx);
                    if (!why) return null;
                    return (
                      <div key={c.id} className="muted" data-testid={`blocked-${c.id}`}>
                        「{c.text}」不可选：{why.message}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {inReplay && replayIndex! >= replay.route.length && (
            <div className="pill ok" style={{ marginTop: 8 }}>路线回放完毕，已到达验证的目标结局。</div>
          )}
        </div>

        {history.length > 0 && (
          <div className="card">
            <h3>本段历程</h3>
            {history.map((step, idx) => (
              <div className="route-step" key={idx}>
                <strong>第 {idx + 1} 步</strong>{step.atMs !== undefined ? `（${step.atMs}ms）` : ''}：{step.choiceText}
                <div className="muted">条件（按旧状态判断）：{step.conditionText ?? '无条件'} · 效果：{step.effectTexts.join('；') || '无'}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="side-stack">
        <div className="card">
          <h3>存档（{saves.length}）</h3>
          <p className="muted">存档绑定快照 id、作品 id 与内容哈希；限时场景另存剩余时间、代次与已执行集合。换快照或内容变化都会被拒绝读取。</p>
          {saves.length === 0 && <p className="muted">还没有存档。</p>}
          {saves.map((save) => {
            const valid = verifySaveBinding(save, activeSnapshot);
            return (
              <div key={save.saveId} className="choice-item" style={{ marginBottom: 8 }}>
                <div className="flex-between">
                  <strong>{save.label}</strong>
                  <span className={`pill ${valid ? 'ok' : 'err'}`}>{valid ? '绑定匹配' : '快照不匹配'}</span>
                </div>
                <div className="muted">
                  场景：{getScene(project, save.state.sceneId)?.title ?? save.state.sceneId} · 步数 {save.history.length}
                </div>
                {save.timed && (
                  <div className="muted">
                    限时：{save.timed.elapsed}/{save.timed.duration}ms · 剩余 {save.timed.duration - save.timed.elapsed}ms · 代次 #{save.timed.generation}
                    {save.timed.paused ? ' · 暂停中' : ''}
                  </div>
                )}
                <div className="muted">{new Date(save.savedAt).toLocaleString()}</div>
                <div className="row" style={{ marginTop: 6 }}>
                  <button className="small-btn primary" disabled={!valid} onClick={() => loadSave(save)}>读取</button>
                  <button className="small-btn danger" onClick={() => removeSave(save.saveId)}>删除</button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
