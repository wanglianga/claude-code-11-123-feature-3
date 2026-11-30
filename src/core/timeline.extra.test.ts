import { describe, expect, it } from 'vitest';
import { createSampleStory } from './sampleStory';
import { applyChoice, getScene, initialState, advanceTimeline } from './engine';
import { previewTimedScene } from './timeline';
import type { StoryProject, StoryState } from './types';

function bridgeEntry(p: StoryProject): StoryState {
  return applyChoice(p, initialState(p), 'c_to_bridge').state;
}

describe('同刻先后与临界时刻', () => {
  it('同一时刻“先收回钥匙、后开放出口”：收回先执行，出口立刻不可点', () => {
    const p = structuredClone(createSampleStory());
    const scene = getScene(p, 'bridge')!;
    // 70ms：收回钥匙；同时把出口开放时刻设为 70ms（左闭 → 70ms 起本应可点）
    const escape = scene.choices.find((c) => c.id === 'c_escape')!;
    escape.openAt = 70;
    // 再登记一个 70ms 的“授予”事件，但优先级更低（更晚执行）
    scene.timing!.events.push({
      id: 'ev_late_grant',
      seq: 4,
      at: 70,
      priority: 2,
      text: '迟到的授予',
      condition: null,
      effects: { itemOps: [{ item: 'key', delta: 1 }], setFlags: [], clearFlags: [] },
    });
    const entry = bridgeEntry(p);
    // 70ms 处：先 70ms 的收回（priority 0, seq 2），再开放窗口判定前先跑完所有 70ms 事件
    const tl = advanceTimeline(p, scene, entry, 70, []);
    // 收回(-1) 在 seq2，迟到授予(+1) 在 seq4 → 净 0，钥匙仍为 0
    expect(tl.state.inventory.key).toBe(0);
    const r = previewTimedScene({ project: p, sceneId: 'bridge', entryState: entry, horizon: 160 });
    const ranges = r.choices.find((c) => c.choiceId === 'c_escape')!.ranges;
    // 70ms 起窗口开放但无钥匙 → 仍不可执行；100ms 授予后到 140ms 之间可执行
    expect(ranges).toEqual([{ start: 100, end: 140 }]);
    expect(r.methodsAgree).toBe(true);
  });

  it('逐毫秒与区间法在“窗口开放但条件来回翻转”时仍一致（不相连窗口不合并）', () => {
    const p = structuredClone(createSampleStory());
    const scene = getScene(p, 'bridge')!;
    // 出口从 0 一直开放；钥匙 40 授、70 收、100 授 → 窗口被切成 [40,70)、[100,160)
    const escape = scene.choices.find((c) => c.id === 'c_escape')!;
    escape.openAt = 0;
    escape.closeAt = 160;
    const entry = bridgeEntry(p);
    const r = previewTimedScene({ project: p, sceneId: 'bridge', entryState: entry, horizon: 160 });
    const ranges = r.choices.find((c) => c.choiceId === 'c_escape')!.ranges;
    expect(ranges).toEqual([{ start: 40, end: 70 }, { start: 100, end: 160 }]);
    expect(r.methodsAgree).toBe(true);
    // 段数：边界 0,40,70,100,160 → 4 段
    expect(r.boundaries).toEqual([0, 40, 70, 100, 160]);
    expect(r.segmentCount).toBe(4);
  });

  it('预演末端前最后 1ms 仍计入窗口（左闭右开）', () => {
    const p = structuredClone(createSampleStory());
    const entry = bridgeEntry(p);
    const r = previewTimedScene({ project: p, sceneId: 'bridge', entryState: entry, horizon: 141 });
    const ranges = r.choices.find((c) => c.choiceId === 'c_escape')!.ranges;
    // 141ms 覆盖到 140ms 之前；窗口右端 140 仍为开区间边界
    expect(ranges).toEqual([{ start: 40, end: 70 }, { start: 100, end: 140 }]);
    expect(r.perMsChecked).toBe(141);
  });
});
