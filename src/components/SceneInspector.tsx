import { useState } from 'react';
import type { Choice, Scene, StoryProject, TimedEvent } from '../core/types';
import { conditionToText } from '../core/condition';
import { effectToTexts } from '../core/engine';
import { emptyChoice, emptyTimedEvent } from '../state/projectFactory';
import ConditionBuilder from './ConditionBuilder';
import EffectsEditor from './EffectsEditor';

interface Props {
  project: StoryProject;
  scene: Scene;
  selectedChoiceId: string | null;
  onSelectChoice: (choiceId: string | null) => void;
  onChange: (next: StoryProject) => void;
}

export default function SceneInspector({
  project,
  scene,
  selectedChoiceId,
  onSelectChoice,
  onChange,
}: Props) {
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const patchScene = (mutate: (s: Scene) => void) => {
    onChange({
      ...project,
      scenes: project.scenes.map((s) => {
        if (s.id !== scene.id) return s;
        const clone = structuredClone(s);
        mutate(clone);
        return clone;
      }),
      updatedAt: new Date().toISOString(),
    });
  };

  const patchChoice = (choiceId: string, mutate: (c: Choice) => void) => {
    patchScene((s) => {
      const c = s.choices.find((x) => x.id === choiceId);
      if (c) mutate(c);
    });
  };

  const addChoice = () => {
    const choice = emptyChoice(project.scenes.find((s) => s.id !== scene.id)?.id ?? scene.id);
    patchScene((s) => s.choices.push(choice));
    onSelectChoice(choice.id);
  };

  const deleteScene = () => {
    if (!window.confirm(`删除场景「${scene.title}」？指向它的连线会变成悬空连线。`)) return;
    onChange({
      ...project,
      scenes: project.scenes.filter((s) => s.id !== scene.id),
      startSceneId: project.startSceneId === scene.id ? null : project.startSceneId,
      updatedAt: new Date().toISOString(),
    });
    onSelectChoice(null);
  };

  const selected = scene.choices.find((c) => c.id === selectedChoiceId) ?? null;

  return (
    <div className="stack">
      <div className="card">
        <h3>场景属性</h3>
        <div className="stack">
          <div>
            <label>标题</label>
            <input value={scene.title} onChange={(e) => patchScene((s) => { s.title = e.target.value; })} />
          </div>
          <div>
            <label>正文（玩家看到的场景文字）</label>
            <textarea rows={5} value={scene.text} onChange={(e) => patchScene((s) => { s.text = e.target.value; })} />
          </div>
          <div className="row">
            <label className="fixed" style={{ margin: 0 }}>
              <input
                type="checkbox"
                style={{ width: 'auto', marginRight: 6 }}
                checked={scene.ending}
                onChange={(e) => patchScene((s) => { s.ending = e.target.checked; })}
              />
              结局场景（不再提供选择）
            </label>
          </div>
          <div className="row">
            <button
              className="small-btn"
              disabled={project.startSceneId === scene.id}
              onClick={() => onChange({ ...project, startSceneId: scene.id, updatedAt: new Date().toISOString() })}
            >
              {project.startSceneId === scene.id ? '★ 已是起点' : '设为起点'}
            </button>
            <button className="small-btn danger" onClick={deleteScene}>删除场景</button>
          </div>
          <div className="muted">
            画布坐标 ({Math.round(scene.x)}, {Math.round(scene.y)})，可直接在左侧拖拽节点；拖节点右侧圆点到另一节点可连线。
          </div>
        </div>
      </div>

      <div className="card">
        <div className="flex-between">
          <h3 style={{ margin: 0 }}>限时场景</h3>
          <label className="fixed" style={{ margin: 0, color: 'var(--text)' }}>
            <input
              type="checkbox"
              style={{ width: 'auto', marginRight: 6 }}
              checked={!!scene.timing}
              onChange={(e) =>
                patchScene((s) => {
                  if (e.target.checked) {
                    s.timing = { duration: 160, events: [] };
                  } else {
                    s.timing = null;
                  }
                })
              }
            />
            启用限时逻辑时钟
          </label>
        </div>
        {!scene.timing && (
          <p className="muted">启用后，本场景的玩家选择可声明开始/停止开放时刻（以进入时刻为 0，左闭右开），并登记定时事件。</p>
        )}
        {scene.timing && (
          <div className="stack" style={{ marginTop: 8 }}>
            <div>
              <label>场景时限（非负整数逻辑毫秒）</label>
              <input
                type="number"
                min={0}
                value={scene.timing.duration}
                aria-label="场景时限"
                onChange={(e) => patchScene((s) => { if (s.timing) s.timing.duration = Number(e.target.value); })}
              />
            </div>
            <div className="flex-between">
              <label style={{ margin: 0 }}>定时事件（{scene.timing.events.length}）</label>
              <button
                className="small-btn"
                onClick={() =>
                  patchScene((s) => {
                    if (!s.timing) return;
                    const nextSeq = s.timing.events.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
                    const ev = emptyTimedEvent(nextSeq);
                    s.timing.events.push(ev);
                  })
                }
              >
                + 事件
              </button>
            </div>
            {scene.timing.events.map((ev) => (
              <div
                key={ev.id}
                className={`choice-item ${selectedEventId === ev.id ? 'selected' : ''}`}
                onClick={() => setSelectedEventId(ev.id)}
                style={{ cursor: 'pointer' }}
              >
                <div className="flex-between">
                  <strong>#{ev.seq} · {ev.text || '（未命名事件）'}</strong>
                  <button
                    className="small-btn danger"
                    onClick={(e) => {
                      e.stopPropagation();
                      patchScene((s) => {
                        if (s.timing) s.timing.events = s.timing.events.filter((x) => x.id !== ev.id);
                      });
                      if (selectedEventId === ev.id) setSelectedEventId(null);
                    }}
                  >
                    删
                  </button>
                </div>
                <div className="muted">
                  期限 {ev.at}ms · 优先级 {ev.priority} · 条件 {conditionToText(ev.condition)} · 效果 {effectToTexts(project, ev.effects).join('；') || '无'}
                </div>
              </div>
            ))}
            {scene.timing.events.length === 0 && <span className="muted">暂无定时事件（场景内的状态变化只来自已登记的定时事件）。</span>}

            {(() => {
              const ev: TimedEvent | undefined = scene.timing?.events.find((e) => e.id === selectedEventId);
              if (!ev) return null;
              const patchEvent = (mutate: (e: TimedEvent) => void) =>
                patchScene((s) => {
                  const target = s.timing?.events.find((x) => x.id === ev.id);
                  if (target) mutate(target);
                });
              return (
                <div className="cond-node" style={{ background: '#fff' }}>
                  <div className="flex-between">
                    <strong>事件详情 #{ev.seq}</strong>
                  </div>
                  <div className="stack" style={{ marginTop: 6 }}>
                    <div>
                      <label>事件文字</label>
                      <input value={ev.text} onChange={(e) => patchEvent((x) => { x.text = e.target.value; })} />
                    </div>
                    <div className="row">
                      <div>
                        <label>期限 at（正整数毫秒）</label>
                        <input type="number" min={1} value={ev.at} onChange={(e) => patchEvent((x) => { x.at = Number(e.target.value); })} />
                      </div>
                      <div>
                        <label>稳定事件号 seq</label>
                        <input type="number" min={0} value={ev.seq} onChange={(e) => patchEvent((x) => { x.seq = Number(e.target.value); })} />
                      </div>
                      <div>
                        <label>作者优先级（小者先）</label>
                        <input type="number" value={ev.priority} onChange={(e) => patchEvent((x) => { x.priority = Number(e.target.value); })} />
                      </div>
                    </div>
                    <div>
                      <label>触发条件（在前项事件执行后的状态上判断）</label>
                      <ConditionBuilder
                        condition={ev.condition}
                        project={project}
                        onChange={(next) => patchEvent((x) => { x.condition = next; })}
                      />
                    </div>
                    <div>
                      <label>事件效果（条件成立时整体原子应用）</label>
                      <EffectsEditor
                        effect={ev.effects}
                        project={project}
                        onChange={(next) => patchEvent((x) => { x.effects = next; })}
                      />
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </div>

      <div className="card">
        <div className="flex-between">
          <h3 style={{ margin: 0 }}>选择与连线（{scene.choices.length}）</h3>
          <button className="small-btn" disabled={scene.ending} onClick={addChoice}>
            + 新选择
          </button>
        </div>
        {scene.ending && <p className="muted">结局场景的选择不会对玩家显示。</p>}
        <div className="stack" style={{ marginTop: 8 }}>
          {scene.choices.map((c) => (
            <div
              key={c.id}
              className={`choice-item ${selectedChoiceId === c.id ? 'selected' : ''}`}
              onClick={() => onSelectChoice(c.id)}
            >
              <div className="flex-between">
                <strong>{c.text || '（未命名选择）'}</strong>
                <button
                  className="small-btn danger"
                  onClick={(e) => {
                    e.stopPropagation();
                    patchScene((s) => {
                      s.choices = s.choices.filter((x) => x.id !== c.id);
                    });
                    if (selectedChoiceId === c.id) onSelectChoice(null);
                  }}
                >
                  删
                </button>
              </div>
              <div className="muted">
                条件：{conditionToText(c.condition)} · 目标：{project.scenes.find((s) => s.id === c.target)?.title ?? c.target}
                {scene.timing && ` · 窗口 [${c.openAt ?? 0}, ${c.closeAt ?? scene.timing.duration})`}
              </div>
            </div>
          ))}
          {scene.choices.length === 0 && <span className="muted">暂无选择。</span>}
        </div>
      </div>

      {selected && (
        <div className="card">
          <h3>选择详情</h3>
          <div className="stack">
            <div>
              <label>选项文字</label>
              <input
                value={selected.text}
                onChange={(e) => patchChoice(selected.id, (c) => { c.text = e.target.value; })}
              />
            </div>
            <div>
              <label>连线目标场景</label>
              <select
                value={selected.target}
                onChange={(e) => patchChoice(selected.id, (c) => { c.target = e.target.value; })}
              >
                {project.scenes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title || s.id}{s.ending ? '（结局）' : ''}
                  </option>
                ))}
              </select>
            </div>
            {scene.timing && (
              <div className="row">
                <div>
                  <label>开始开放 openAt（ms，左闭）</label>
                  <input
                    type="number"
                    min={0}
                    value={selected.openAt ?? 0}
                    aria-label="开始开放"
                    onChange={(e) => patchChoice(selected.id, (c) => { c.openAt = Number(e.target.value); })}
                  />
                </div>
                <div>
                  <label>停止开放 closeAt（ms，右开）</label>
                  <input
                    type="number"
                    min={0}
                    value={selected.closeAt ?? scene.timing!.duration}
                    aria-label="停止开放"
                    onChange={(e) => patchChoice(selected.id, (c) => { c.closeAt = Number(e.target.value); })}
                  />
                </div>
              </div>
            )}
            <div>
              <label>显示条件（先按旧状态判断，不成立则玩家看不到该选项）</label>
              <ConditionBuilder
                condition={selected.condition}
                project={project}
                onChange={(next) => patchChoice(selected.id, (c) => { c.condition = next; })}
              />
            </div>
            <div>
              <label>效果（全部校验通过后才会同时应用）</label>
              <EffectsEditor
                effect={selected.effects}
                project={project}
                onChange={(next) => patchChoice(selected.id, (c) => { c.effects = next; })}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
