import { describe, expect, it } from 'vitest';
import { createSampleStory } from './sampleStory';
import { initialState, applyChoice, advanceTimeline, buildContext, getScene } from './engine';
import {
  advanceTimedRuntime,
  enterTimedScene,
  previewTimedScene,
  reenterTimedScene,
} from './timeline';
import { createSave, verifySaveBinding } from './transfer';
import { publishProject } from './publish';
import { validateProject } from './validation';
import type { StoryProject, StoryState } from './types';

function sample(): StoryProject {
  return structuredClone(createSampleStory());
}

function bridgeEntry(project: StoryProject): StoryState {
  // 玩家从村口走向断桥（无条件选择），进入时刻无钥匙
  const start = initialState(project);
  return applyChoice(project, start, 'c_to_bridge').state;
}

describe('样例限时场景预演（160ms）', () => {
  it('逐毫秒检查 160 个时点，窗口恰为 [40,70) 与 [100,140)', () => {
    const p = sample();
    const scene = getScene(p, 'bridge')!;
    const entry = bridgeEntry(p);
    expect(entry.inventory.key).toBe(0);

    const r = previewTimedScene({ project: p, sceneId: 'bridge', entryState: entry, horizon: 160 });
    const escape = r.choices.find((c) => c.choiceId === 'c_escape')!;
    expect(escape.ranges).toEqual([
      { start: 40, end: 70 },
      { start: 100, end: 140 },
    ]);
    expect(escape.firstExecutable).toBe(40);
    expect(escape.openAt).toBe(20);
    expect(escape.closeAt).toBe(140);
    expect(escape.targetTitle).toBe('结局 · 桥的另一端');

    // 逐毫秒：160 个时点，每个时点是否可执行都对齐窗口
    expect(r.perMsChecked).toBe(160);
    for (let t = 0; t < 160; t += 1) {
      const ctx = buildContext(p);
      const tl = advanceTimeline(p, scene, entry, t, [], ctx);
      // 钥匙持有期：40-70 与 100 之后；空档 70-100 确实无钥匙（不因 open 窗口被填满）
      const holdsKey = (t >= 40 && t < 70) || t >= 100;
      expect(tl.state.inventory.key >= 1).toBe(holdsKey);
    }

    // 区间法：按 0,20,40,70,100,140,160 切 6 段
    expect(r.boundaries).toEqual([0, 20, 40, 70, 100, 140, 160]);
    expect(r.segmentCount).toBe(6);

    // 另计 3 次事件执行
    expect(r.eventsExecuted).toBe(3);
    expect(r.executedEventIds).toEqual(['ev_grant_1', 'ev_revoke', 'ev_grant_2']);

    // 两种方法窗口一致
    expect(r.methodsAgree).toBe(true);
  });

  it('不能把 70 至 100 的空档填成可逃离，且不可选原因可解释', () => {
    const p = sample();
    const entry = bridgeEntry(p);
    const r = previewTimedScene({ project: p, sceneId: 'bridge', entryState: entry, horizon: 160 });
    const escape = r.choices.find((c) => c.choiceId === 'c_escape')!;
    const blockedKinds = escape.blocked.map((b) => `${b.start}-${b.end}:${b.kind}`);
    // 0-20 尚未开放；20-40 条件不成立（无钥匙）；70-100 条件不成立（钥匙被收回）
    expect(blockedKinds).toContain('0-20:not-open-yet');
    expect(blockedKinds).toContain('20-40:condition-false');
    expect(blockedKinds).toContain('70-100:condition-false');
    expect(blockedKinds).toContain('140-160:closed');
    // 空档不被并入任何可执行窗口
    expect(escape.ranges.some((x) => x.start < 100 && x.end > 70)).toBe(false);
  });

  it('同一时刻先处理到期事件、再判选择（临界时刻点击）', () => {
    const p = sample();
    const scene = getScene(p, 'bridge')!;
    // 钥匙在 40ms 授予、逃离 20..140 开放：40ms 恰好可点（事件先于选择）
    const escape = scene.choices.find((c) => c.id === 'c_escape')!;
    expect(escape.openAt).toBe(20);
    const entry = bridgeEntry(p);
    const r = previewTimedScene({ project: p, sceneId: 'bridge', entryState: entry, horizon: 160 });
    const ranges = r.choices.find((c) => c.choiceId === 'c_escape')!.ranges;
    expect(ranges[0].start).toBe(40);
    // 139ms 仍可点，140ms 起停止开放（左闭右开）
    expect(ranges[1]).toEqual({ start: 100, end: 140 });
  });

  it('同一时刻先按作者优先级、再按稳定事件号，逐项使用前项执行后的状态', () => {
    const p = sample();
    const scene = getScene(p, 'bridge')!;
    scene.timing!.events = [
      // 同为 50ms：priority 小的先跑，把钥匙授予；后一项读前项结果
      {
        id: 'ev_low',
        seq: 9,
        at: 50,
        priority: 0,
        text: '授予钥匙',
        condition: null,
        effects: { itemOps: [{ item: 'key', delta: 1 }], setFlags: [], clearFlags: [] },
      },
      {
        id: 'ev_high',
        seq: 1,
        at: 50,
        priority: 1,
        text: '有钥匙才响铃',
        condition: { kind: 'cmp', item: 'key', op: '>=', value: 1 },
        effects: { itemOps: [], setFlags: ['alarm'], clearFlags: [] },
      },
    ];
    p.flags.push({ id: 'alarm', name: '铃响' });
    const entry = bridgeEntry(p);
    const tl = advanceTimeline(p, scene, entry, 50, []);
    expect(tl.executed).toEqual(['ev_low', 'ev_high']);
    expect(tl.state.inventory.key).toBe(1);
    expect(tl.state.flags).toContain('alarm');
  });

  it('优先级相同时按稳定事件号升序处理', () => {
    const p = sample();
    const scene = getScene(p, 'bridge')!;
    scene.timing!.events = [
      { id: 'ev_b', seq: 2, at: 30, priority: 0, text: 'B', condition: null,
        effects: { itemOps: [{ item: 'key', delta: 1 }], setFlags: [], clearFlags: [] } },
      { id: 'ev_a', seq: 1, at: 30, priority: 0, text: 'A', condition: { kind: 'cmp', item: 'key', op: '==', value: 0 },
        effects: { itemOps: [], setFlags: ['first_seen'], clearFlags: [] } },
      { id: 'ev_c', seq: 3, at: 30, priority: 0, text: 'C', condition: { kind: 'cmp', item: 'key', op: '>=', value: 1 },
        effects: { itemOps: [], setFlags: ['second_seen'], clearFlags: [] } },
    ];
    p.flags.push({ id: 'first_seen', name: '先见' }, { id: 'second_seen', name: '后见' });
    const entry = bridgeEntry(p);
    const tl = advanceTimeline(p, scene, entry, 30, []);
    expect(tl.executed).toEqual(['ev_a', 'ev_b', 'ev_c']);
    expect(tl.state.flags).toContain('first_seen');
    expect(tl.state.flags).toContain('second_seen');
  });

  it('修改事件条件会让窗口改变（预演随场景修订失效的口径）', () => {
    const p = sample();
    const entry = bridgeEntry(p);
    const before = previewTimedScene({ project: p, sceneId: 'bridge', entryState: entry, horizon: 160 });
    // 把第 2 次授予改成“仅当没有钥匙时授予”——70ms 收回后再也不会重新授予
    const scene = getScene(p, 'bridge')!;
    const grant2 = scene.timing!.events.find((e) => e.id === 'ev_grant_2')!;
    grant2.condition = { kind: 'cmp', item: 'key', op: '==', value: 0 };
    const after = previewTimedScene({ project: p, sceneId: 'bridge', entryState: entry, horizon: 160 });
    const b = before.choices.find((c) => c.choiceId === 'c_escape')!.ranges;
    const a = after.choices.find((c) => c.choiceId === 'c_escape')!.ranges;
    expect(b).toEqual([{ start: 40, end: 70 }, { start: 100, end: 140 }]);
    // 授予条件改为钥匙==0，100ms 时钥匙为 0，仍成立 → 窗口不变；改成 ==1 才会消失
    expect(a).toEqual(b);
    grant2.condition = { kind: 'cmp', item: 'key', op: '==', value: 1 };
    const after2 = previewTimedScene({ project: p, sceneId: 'bridge', entryState: entry, horizon: 160 });
    expect(after2.choices.find((c) => c.choiceId === 'c_escape')!.ranges).toEqual([{ start: 40, end: 70 }]);
  });
});

describe('限时运行：暂停、跳时、存档与迟到任务', () => {
  it('暂停期间逻辑时间不增长；恢复后按应发生事件顺序推进', () => {
    const p = sample();
    const scene = getScene(p, 'bridge')!;
    const entry = bridgeEntry(p);
    const rt = enterTimedScene(scene, 1)!;
    // 先推进到 30ms（无事件到期）
    const a = advanceTimedRuntime(p, scene, entry, rt, 30, 1)!;
    expect(a.rt.elapsed).toBe(30);
    // 暂停后推进到 120ms → 时间不动
    const paused = { ...a.rt, paused: true };
    const b = advanceTimedRuntime(p, scene, a.state, paused, 120, 1)!;
    expect(b.rt.elapsed).toBe(30);
    expect(b.executed).toEqual([]);
    // 恢复并跳到 120ms：应依次执行 40 授予、70 收回、100 再授予
    const resumed = { ...b.rt, paused: false };
    const c = advanceTimedRuntime(p, scene, b.state, resumed, 120, 1)!;
    expect(c.rt.elapsed).toBe(120);
    expect(c.executed).toEqual(['ev_grant_1', 'ev_revoke', 'ev_grant_2']);
    expect(c.state.inventory.key).toBe(1);
  });

  it('存档保留剩余时间、代次与已执行集合，读档不赠送完整倒计时', () => {
    const p = sample();
    const snapshot = publishProject(p, [], new Date('2026-11-30T00:00:00Z').toISOString()).snapshot!;
    const scene = getScene(p, 'bridge')!;
    const entry = bridgeEntry(p);
    const rt = enterTimedScene(scene, 3)!;
    const adv = advanceTimedRuntime(p, scene, entry, rt, 80, 3)!;
    expect(adv.rt.resolved).toEqual(['ev_grant_1', 'ev_revoke']);
    const save = createSave(snapshot, adv.state, [], '桥中段', new Date().toISOString(), {
      sceneId: scene.id,
      generation: adv.rt.generation,
      elapsed: adv.rt.elapsed,
      duration: adv.rt.duration,
      resolved: adv.rt.resolved,
      paused: true,
    });
    expect(verifySaveBinding(save, snapshot)).toBe(true);
    expect(save.timed?.elapsed).toBe(80);
    expect((save.timed?.duration ?? 0) - (save.timed?.elapsed ?? 0)).toBe(80); // 剩余 80ms，不是完整 160
    expect(save.timed?.generation).toBe(3);
    expect(save.timed?.resolved).toEqual(['ev_grant_1', 'ev_revoke']);
  });

  it('离开后重入另开代次，旧代次迟到任务被拒绝且不能扣新场景物品', () => {
    const p = sample();
    const scene = getScene(p, 'bridge')!;
    const entry = bridgeEntry(p);
    const first = enterTimedScene(scene, 1)!;
    const advanced = advanceTimedRuntime(p, scene, entry, first, 50, 1)!;
    expect(advanced.state.inventory.key).toBe(1);
    // 离开 → 重入：代次变 2、时钟归零、已执行集合清空
    const reentered = reenterTimedScene(advanced.rt, scene)!;
    expect(reentered.generation).toBe(2);
    expect(reentered.elapsed).toBe(0);
    expect(reentered.resolved).toEqual([]);
    // 新场景状态回到进入时刻（无钥匙）
    const newEntry = bridgeEntry(p);
    expect(newEntry.inventory.key).toBe(0);
    // 旧代次的迟到回调（expectedGeneration=1）不能改动新代次状态
    const late = advanceTimedRuntime(p, scene, newEntry, reentered, 50, 1);
    expect(late).toBeNull();
    // 新代次正常推进 50ms 只会执行一次授予，不会被旧的通知多扣一次
    const fresh = advanceTimedRuntime(p, scene, newEntry, reentered, 50, 2)!;
    expect(fresh.executed).toEqual(['ev_grant_1']);
    expect(fresh.state.inventory.key).toBe(1);
  });

  it('迟到任务不得改另一场景/另一发布快照：代次与场景双守卫', () => {
    const p = sample();
    const bridge = getScene(p, 'bridge')!;
    const forest = getScene(p, 'forest')!;
    const entry = bridgeEntry(p);
    const rt = enterTimedScene(bridge, 1)!;
    // 把桥的时钟误用于森林场景 → 拒绝
    expect(advanceTimedRuntime(p, forest, entry, rt, 50, 1)).toBeNull();
  });
});

describe('限时场景静态校验', () => {
  it('样例限时场景零 error', () => {
    expect(validateProject(sample()).filter((i) => i.level === 'error')).toEqual([]);
  });

  it('期限必须为正整数、时限必须非负整数、选择必须离开场景', () => {
    const p = sample();
    const scene = getScene(p, 'bridge')!;
    scene.timing!.events[0].at = 0;
    expect(validateProject(p).some((i) => i.code === 'BAD_EVENT_TIME')).toBe(true);

    const p2 = sample();
    getScene(p2, 'bridge')!.timing!.duration = -1;
    expect(validateProject(p2).some((i) => i.code === 'BAD_DURATION')).toBe(true);

    const p3 = sample();
    getScene(p3, 'bridge')!.choices[0].target = 'bridge';
    expect(validateProject(p3).some((i) => i.code === 'TIMED_SELF_TARGET')).toBe(true);
  });
});
