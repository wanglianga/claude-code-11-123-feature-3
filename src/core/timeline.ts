// 限时场景的预演与运行辅助。
//
// 预演目标是回答：给定「作者选定的进入状态 + 一个场景 + 有限时长」，
// 每个离场选择在哪些整数毫秒可以合法执行，执行后效果会到达哪个场景。
// 预演不宣称证明后续全篇可通关，只对本场景窗口做穷尽检查。
//
// 这里同时实现两种预演组织，便于对照与自检：
//  1. 逐毫秒（perMs）：对 [0, horizon) 的每个整数毫秒都跑一次同一解释器并合并相邻相同结果。
//     结构直接，但大量重复求值。
//  2. 区间法（range）：按「进入点、事件期限、选择开放/关闭、预演末端」切出状态不变区间，
//     只在边界推进一次解释器并求一次选择资格；保留同刻先后与不相连窗口。
// 两种方法必须给出完全相同的可执行窗口。

import {
  advanceTimeline,
  buildContext,
  choiceBlockReasonAt,
  choiceWindow,
  cloneState,
  getScene,
  sceneTiming,
  type ChoiceBlockReason,
} from './engine';
import type { Choice, Scene, StoryProject, StoryState, TimedEvent, TimedRuntimeState } from './types';

export type ExecutableRange = { start: number; end: number }; // 左闭右开 [start, end)

export interface BlockedInterval {
  start: number;
  end: number;
  kind: ChoiceBlockReason['kind'];
  message: string;
}

export interface ChoicePreview {
  choiceId: string;
  choiceText: string;
  target: SceneIdLike;
  targetTitle: string;
  openAt: number;
  closeAt: number;
  ranges: ExecutableRange[];
  firstExecutable: number | null;
  blocked: BlockedInterval[];
}

type SceneIdLike = string;

export interface PreviewSegment {
  start: number;
  end: number;
  stateKey: string;
}

export interface TimedPreviewResult {
  sceneId: string;
  sceneTitle: string;
  horizon: number;
  /** 逐毫秒方法实际检查的时点个数 */
  perMsChecked: number;
  /** 区间法切出的段数（状态不变区间） */
  segmentCount: number;
  /** 区间边界点 */
  boundaries: number[];
  /** 在 [0, horizon] 内实际执行（条件成立且效果成功）的事件次数 */
  eventsExecuted: number;
  executedEventIds: string[];
  skippedEventIds: { id: string; reason: string }[];
  choices: ChoicePreview[];
  segments: PreviewSegment[];
  /** 两种方法窗口是否一致（自检） */
  methodsAgree: boolean;
}

function sceneStateKey(state: StoryState): string {
  const inv = Object.keys(state.inventory)
    .sort()
    .map((k) => `${k}=${state.inventory[k]}`)
    .join(',');
  return `${state.sceneId}|${[...state.flags].sort().join(',')}|${inv}`;
}

function mergeBooleans(flags: boolean[]): ExecutableRange[] {
  const out: ExecutableRange[] = [];
  let start = -1;
  for (let i = 0; i < flags.length; i += 1) {
    if (flags[i] && start < 0) start = i;
    if (!flags[i] && start >= 0) {
      out.push({ start, end: i });
      start = -1;
    }
  }
  if (start >= 0) out.push({ start, end: flags.length });
  return out;
}

function rangesEqual(a: ExecutableRange[], b: ExecutableRange[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((r, i) => r.start === b[i].start && r.end === b[i].end);
}

/** 预演所用的进入状态：调用方提供（场景已设为目标场景） */
export interface PreviewInput {
  project: StoryProject;
  sceneId: string;
  entryState: StoryState;
  horizon: number;
}

/**
 * 生成限时场景预演。两点注意：
 * - 进入状态必须是已在本场景、且尚未处理任何本代次事件的“进入时刻”状态；
 * - horizon 为非负整数，预演覆盖 [0, horizon)。
 */
export function previewTimedScene(input: PreviewInput): TimedPreviewResult {
  const { project, sceneId, entryState, horizon } = input;
  const scene = getScene(project, sceneId);
  const horizonInt = Math.max(0, Math.floor(horizon));
  const base: TimedPreviewResult = {
    sceneId,
    sceneTitle: scene?.title ?? sceneId,
    horizon: horizonInt,
    perMsChecked: 0,
    segmentCount: 0,
    boundaries: [],
    eventsExecuted: 0,
    executedEventIds: [],
    skippedEventIds: [],
    choices: [],
    segments: [],
    methodsAgree: true,
  };
  if (!scene) return base;
  const ctx = buildContext(project);
  const timed = sceneTiming(scene);

  const entry = cloneState(entryState);
  entry.sceneId = scene.id;

  // ---- 方法一：逐毫秒 ----
  // 每个整数毫秒都从进入状态重跑一遍解释器（结构直接、重复求值），
  // 记录每个选择在该毫秒是否可执行。
  const perMsFlags = new Map<string, boolean[]>();
  scene.choices.forEach((c) => perMsFlags.set(c.id, []));
  for (let t = 0; t < horizonInt; t += 1) {
    const tl = advanceTimeline(project, scene, entry, t, [], ctx);
    for (const c of scene.choices) {
      const blocked = choiceBlockReasonAt(project, scene, tl.state, c.id, t, ctx);
      perMsFlags.get(c.id)!.push(blocked === null);
    }
  }
  const perMsRanges = new Map<string, ExecutableRange[]>();
  scene.choices.forEach((c) => perMsRanges.set(c.id, mergeBooleans(perMsFlags.get(c.id)!)));

  // ---- 方法二：区间法 ----
  // 边界 = 进入点 0、所有有效事件期限、所有选择的开放/关闭点、预演末端；
  // 每个区间内状态与选择窗口都不变，只需在区间起点推进一次。
  const boundarySet = new Set<number>([0, horizonInt]);
  if (timed) {
    for (const e of timed.events) {
      if (Number.isInteger(e.at) && e.at >= 0 && e.at <= horizonInt) boundarySet.add(e.at);
    }
  }
  for (const c of scene.choices) {
    const { openAt, closeAt } = choiceWindow(scene, c);
    if (Number.isInteger(openAt) && openAt >= 0 && openAt <= horizonInt) boundarySet.add(openAt);
    if (Number.isInteger(closeAt) && closeAt >= 0 && closeAt <= horizonInt) boundarySet.add(closeAt);
  }
  const boundaries = [...boundarySet].filter((b) => b >= 0 && b <= horizonInt).sort((a, b) => a - b);
  // 保证末端 0 与 horizon 都在，且互不相等（horizon=0 时退化为单点）
  if (boundaries.length === 0 || boundaries[0] !== 0) boundaries.unshift(0);
  if (boundaries[boundaries.length - 1] !== horizonInt) boundaries.push(horizonInt);

  const rangeFlags = new Map<string, ExecutableRange[]>();
  scene.choices.forEach((c) => rangeFlags.set(c.id, []));
  const segments: PreviewSegment[] = [];
  let running: StoryState = entry;
  let resolved: string[] = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const start = boundaries[i];
    const end = boundaries[i + 1];
    if (start >= end) continue;
    // 推进到区间起点：处理所有 at <= start 且尚未处理的事件
    const tl = advanceTimeline(project, scene, running, start, resolved, ctx);
    running = tl.state;
    resolved = tl.resolved;
    segments.push({ start, end, stateKey: sceneStateKey(running) });
    for (const c of scene.choices) {
      const blocked = choiceBlockReasonAt(project, scene, running, c.id, start, ctx);
      if (blocked === null) {
        const list = rangeFlags.get(c.id)!;
        const last = list[list.length - 1];
        if (last && last.end === start) last.end = end;
        else list.push({ start, end });
      }
    }
  }

  // ---- 全程事件执行统计（用于说明事件次数）----
  const full = advanceTimeline(project, scene, entry, horizonInt, [], ctx);

  // ---- 选择明细 ----
  const choices: ChoicePreview[] = scene.choices.map((c: Choice) => {
    const { openAt, closeAt } = choiceWindow(scene, c);
    const ranges = rangeFlags.get(c.id)!;
    // 不可选区间：用边界段反推，逐段取该段起点的原因
    const blocked: BlockedInterval[] = [];
    for (const seg of segments) {
      const blockedHere = choiceBlockReasonAt(project, scene, replayStateAt(project, scene, entry, seg.start, ctx), c.id, seg.start, ctx);
      if (blockedHere) blocked.push({ start: seg.start, end: seg.end, kind: blockedHere.kind, message: blockedHere.message });
    }
    const targetScene = getScene(project, c.target);
    return {
      choiceId: c.id,
      choiceText: c.text,
      target: c.target,
      targetTitle: targetScene?.title ?? c.target,
      openAt,
      closeAt,
      ranges,
      firstExecutable: ranges.length > 0 ? ranges[0].start : null,
      blocked,
    };
  });

  const methodsAgree = scene.choices.every((c) => rangesEqual(perMsRanges.get(c.id)!, rangeFlags.get(c.id)!));

  return {
    ...base,
    perMsChecked: horizonInt,
    segmentCount: segments.length,
    boundaries,
    eventsExecuted: full.executed.length,
    executedEventIds: full.executed,
    skippedEventIds: full.skipped,
    choices,
    segments,
    methodsAgree,
  };
}

/** 重放到时刻 t 的状态（预演内部用于取不可选原因） */
function replayStateAt(
  project: StoryProject,
  scene: Scene,
  entry: StoryState,
  t: number,
  ctx: ReturnType<typeof buildContext>,
): StoryState {
  return advanceTimeline(project, scene, entry, t, [], ctx).state;
}

/** 供界面展示：事件按稳定顺序列出 */
export function orderedEvents(scene: Scene | undefined): TimedEvent[] {
  const timing = sceneTiming(scene);
  if (!timing) return [];
  return [...timing.events].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

// ---------------------------------------------------------------------------
// 真实试玩用的时钟推进（带代次守卫）
// ---------------------------------------------------------------------------

/** 进入限时场景：开新代次，时钟归零，尚无事件处理 */
export function enterTimedScene(scene: Scene, generation: number): TimedRuntimeState | null {
  const timing = sceneTiming(scene);
  if (!timing) return null;
  return {
    sceneId: scene.id,
    generation,
    elapsed: 0,
    duration: timing.duration,
    resolved: [],
    paused: false,
  };
}

export interface TimedAdvanceOutcome {
  rt: TimedRuntimeState;
  state: StoryState;
  executed: string[];
  skipped: { id: string; reason: string }[];
}

/**
 * 把时钟推进到 targetElapsed。任何一项守卫失败都返回 null（迟到/过期回调）：
 * - 传入的 rt 属于 expectedGeneration 之外的代次 → 拒绝（迟到任务不得改新代次）；
 * - 场景不匹配 → 拒绝；
 * - 暂停中 → 时钟不增长，原样返回（executed 空）。
 * 恢复/跳时都按应发生的事件顺序推进（advanceTimeline 负责稳定顺序）。
 */
export function advanceTimedRuntime(
  project: StoryProject,
  scene: Scene,
  state: StoryState,
  rt: TimedRuntimeState,
  targetElapsed: number,
  expectedGeneration: number,
  ctx = buildContext(project),
): TimedAdvanceOutcome | null {
  if (rt.generation !== expectedGeneration) return null;
  if (rt.sceneId !== scene.id || state.sceneId !== scene.id) return null;
  if (rt.paused) {
    return { rt: { ...rt }, state: cloneState(state), executed: [], skipped: [] };
  }
  const clamped = Math.max(rt.elapsed, Math.min(Math.max(0, Math.floor(targetElapsed)), rt.duration));
  const tl = advanceTimeline(project, scene, state, clamped, rt.resolved, ctx);
  return {
    rt: { ...rt, elapsed: clamped, resolved: tl.resolved },
    state: tl.state,
    executed: tl.executed,
    skipped: tl.skipped,
  };
}

/** 重开同一场景（离开后重入）：代次 +1，时钟归零，已处理集合清空 */
export function reenterTimedScene(rt: TimedRuntimeState, scene: Scene): TimedRuntimeState | null {
  return enterTimedScene(scene, rt.generation + 1);
}

/**
 * 构造「从某整数毫秒启动试玩」所需的状态与运行时钟：
 * 重放本代次 [0, at) 的事件，时钟停在 at 且未暂停。
 */
export function jumpToMoment(
  project: StoryProject,
  scene: Scene,
  entryState: StoryState,
  at: number,
  generation: number,
  ctx = buildContext(project),
): { state: StoryState; rt: TimedRuntimeState } | null {
  const timing = sceneTiming(scene);
  if (!timing) return null;
  const clamped = Math.max(0, Math.min(Math.floor(at), timing.duration));
  const tl = advanceTimeline(project, scene, { ...cloneState(entryState), sceneId: scene.id }, clamped, [], ctx);
  return {
    state: tl.state,
    rt: {
      sceneId: scene.id,
      generation,
      elapsed: clamped,
      duration: timing.duration,
      resolved: tl.resolved,
      paused: false,
    },
  };
}
