// 故事运行引擎：条件按旧状态判断，效果通过全部校验后原子应用。
// 任何一步失败都不会产生部分效果——不会“扣一半物品”。
// 限时场景：逻辑毫秒为非负整数、可暂停、可手动推进；事件按期限+优先级+事件号稳定处理。

import { isConditionMet, conditionToText, type ConditionContext } from './condition';
import type {
  Choice,
  Effect,
  ItemDef,
  PlayStep,
  Scene,
  SceneTiming,
  StoryProject,
  StoryState,
  TimedEvent,
} from './types';

export class ChoiceApplicationError extends Error {}

export function buildContext(project: StoryProject): ConditionContext {
  const itemDefs = new Map<string, ItemDef>();
  project.items.forEach((item) => itemDefs.set(item.id, item));
  return { itemDefs, declaredFlags: new Set(project.flags.map((f) => f.id)) };
}

export function itemName(project: StoryProject, itemId: string): string {
  return project.items.find((i) => i.id === itemId)?.name ?? itemId;
}

export function flagName(project: StoryProject, flagId: string): string {
  return project.flags.find((f) => f.id === flagId)?.name ?? flagId;
}

/** 从工程声明构造完整初态 */
export function initialState(project: StoryProject): StoryState {
  const inventory: Record<string, number> = {};
  project.items.forEach((item) => {
    inventory[item.id] = project.initialInventory[item.id] ?? 0;
  });
  return {
    sceneId: project.startSceneId ?? '',
    flags: [...project.initialFlags],
    inventory,
  };
}

export function getScene(project: StoryProject, sceneId: string): Scene | undefined {
  return project.scenes.find((s) => s.id === sceneId);
}

function integerDelta(value: number): boolean {
  return Number.isInteger(value);
}

/**
 * 把效果渲染成中文摘要，用于回放与存档。
 * 同一物品的多条增减先合计，净值为 0 的操作不显示。
 */
export function effectToTexts(project: StoryProject, effect: Effect): string[] {
  const texts: string[] = [];
  const merged = new Map<string, number>();
  effect.itemOps.forEach((op) => {
    if (!integerDelta(op.delta)) return;
    merged.set(op.item, (merged.get(op.item) ?? 0) + op.delta);
  });
  merged.forEach((delta, itemId) => {
    if (delta === 0) return;
    const name = itemName(project, itemId);
    if (delta > 0) texts.push(`获得 ${name} ×${delta}`);
    else texts.push(`失去 ${name} ×${Math.abs(delta)}`);
  });
  effect.setFlags.forEach((f) => texts.push(`标记置真：${flagName(project, f)}`));
  effect.clearFlags.forEach((f) => texts.push(`标记置假：${flagName(project, f)}`));
  return texts;
}

/**
 * 把效果原子地应用到当前状态（不切换场景），失败时抛错且不改动入参。
 * 供选择与定时事件共用，保证两处使用同一套条件/效果口径。
 */
export function applyEffectToState(
  project: StoryProject,
  state: StoryState,
  effect: Effect,
  ctx: ConditionContext = buildContext(project),
): StoryState {
  // 标记冲突先判（同次应用要求同时置真与置假 → 拒绝）
  const conflict = effect.setFlags.find((f) => effect.clearFlags.includes(f));
  if (conflict) {
    throw new ChoiceApplicationError(`标记「${flagName(project, conflict)}」被同次应用同时置真与置假`);
  }
  effect.setFlags.forEach((f) => {
    if (!ctx.declaredFlags.has(f)) throw new ChoiceApplicationError(`效果引用了未声明标记：${f}`);
  });
  effect.clearFlags.forEach((f) => {
    if (!ctx.declaredFlags.has(f)) throw new ChoiceApplicationError(`效果引用了未声明标记：${f}`);
  });

  // 同物品增减合计
  const merged = new Map<string, number>();
  for (const op of effect.itemOps) {
    if (!integerDelta(op.delta)) {
      throw new ChoiceApplicationError(`物品变化量必须是整数：${op.item} -> ${op.delta}`);
    }
    if (!ctx.itemDefs.has(op.item)) {
      throw new ChoiceApplicationError(`效果引用了未声明物品：${op.item}`);
    }
    merged.set(op.item, (merged.get(op.item) ?? 0) + op.delta);
  }

  // 核对数量范围（基于旧数量 + 合计增量）
  const nextInventory: Record<string, number> = { ...state.inventory };
  for (const [itemId, delta] of merged) {
    const def = ctx.itemDefs.get(itemId)!;
    const current = state.inventory[itemId] ?? 0;
    const next = current + delta;
    if (next < 0) {
      throw new ChoiceApplicationError(`物品「${def.name}」将变为 ${next}，不能低于 0`);
    }
    if (next > def.max) {
      throw new ChoiceApplicationError(`物品「${def.name}」将变为 ${next}，超过上限 ${def.max}`);
    }
    nextInventory[itemId] = next;
  }

  const flagSet = new Set(state.flags);
  effect.clearFlags.forEach((f) => flagSet.delete(f));
  effect.setFlags.forEach((f) => flagSet.add(f));

  return {
    sceneId: state.sceneId,
    flags: [...flagSet].sort(),
    inventory: nextInventory,
  };
}

export interface ApplyResult {
  state: StoryState;
  step: PlayStep;
}

/**
 * 执行一次选择，严格按题目规定的顺序：
 * 1. 在旧状态上判断条件（不满足直接失败，状态不变）
 * 2. 同物品增减先合计
 * 3. 核对数量范围 [0, max]
 * 4. 同一标记同时被要求置真与置假 → 拒绝
 * 5. 全部通过后才同时应用效果并切换场景
 */
export function applyChoice(
  project: StoryProject,
  state: StoryState,
  choiceId: string,
  ctx: ConditionContext = buildContext(project),
  atMs?: number,
): ApplyResult {
  const scene = getScene(project, state.sceneId);
  if (!scene) {
    throw new ChoiceApplicationError(`当前场景不存在：${state.sceneId}`);
  }
  if (scene.ending) {
    throw new ChoiceApplicationError('结局场景不再提供可执行选择');
  }
  const choice = scene.choices.find((c) => c.id === choiceId);
  if (!choice) {
    throw new ChoiceApplicationError(`当前场景不存在该选项：${choiceId}`);
  }

  // 1. 条件按旧状态判断
  if (!isConditionMet(choice.condition, state, ctx)) {
    throw new ChoiceApplicationError('选项条件在当前状态下不成立');
  }

  // 限时场景若显式给出执行时刻 atMs，则必须落在开放区间 [openAt, closeAt) 内。
  // 真实试玩与预演都传 atMs，确保“按钮可点”与“执行合法”同一口径。
  if (atMs !== undefined && scene.timing) {
    const duration = scene.timing.duration;
    const openAt = choice.openAt ?? 0;
    const closeAt = choice.closeAt ?? duration;
    if (atMs < openAt || atMs >= closeAt) {
      throw new ChoiceApplicationError(
        `选择不在开放窗口内：[${openAt}, ${closeAt})，当前 ${atMs}ms`,
      );
    }
  }

  const target = getScene(project, choice.target);
  if (!target) {
    throw new ChoiceApplicationError(`选项指向不存在的场景：${choice.target}`);
  }

  // 2-5. 原子应用效果（切场景前先校验全部通过）
  const nextState = applyEffectToState(project, state, choice.effects, ctx);
  nextState.sceneId = choice.target;

  const step: PlayStep = {
    sceneId: scene.id,
    choiceId: choice.id,
    choiceText: choice.text,
    conditionText: choice.condition ? conditionToText(choice.condition) : null,
    conditionPassed: true,
    effectTexts: effectToTexts(project, choice.effects),
    nextSceneId: choice.target,
    atMs,
  };

  return { state: nextState, step };
}

/** 当前场景下条件成立的选项（未考虑时间窗口）；结局场景返回空列表 */
export function availableChoices(
  project: StoryProject,
  state: StoryState,
  ctx: ConditionContext = buildContext(project),
): Choice[] {
  const scene = getScene(project, state.sceneId);
  if (!scene || scene.ending) return [];
  return scene.choices.filter((c) => isConditionMet(c.condition, state, ctx));
}

// ---------------------------------------------------------------------------
// 限时场景：时间窗口、稳定事件顺序与逐时点推进
// ---------------------------------------------------------------------------

export function sceneTiming(scene: Scene | undefined): SceneTiming | null {
  if (!scene || !scene.timing) return null;
  return scene.timing;
}

/** 选择的开放区间（左闭右开），缺省 openAt=0、closeAt=场景时限 */
export function choiceWindow(scene: Scene, choice: Choice): { openAt: number; closeAt: number } {
  const duration = scene.timing?.duration ?? 0;
  const openAt = choice.openAt ?? 0;
  const closeAt = choice.closeAt ?? duration;
  return { openAt, closeAt };
}

/** 在时刻 t 该选择的开放区间是否包含 t（即 openAt <= t < closeAt） */
export function isChoiceOpenAt(scene: Scene, choice: Choice, t: number): boolean {
  const { openAt, closeAt } = choiceWindow(scene, choice);
  return t >= openAt && t < closeAt;
}

/** 事件稳定排序：优先级升序，其次稳定事件号升序 */
export function compareTimedEvents(a: TimedEvent, b: TimedEvent): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.seq !== b.seq) return a.seq - b.seq;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 场景内所有定时事件按期稳定排序（只保留期限 <= duration 的事件） */
export function sortedEvents(timing: SceneTiming | null): TimedEvent[] {
  if (!timing) return [];
  return [...timing.events].sort(compareTimedEvents);
}

export interface TimelineResult {
  state: StoryState;
  /** 处理过后累计已执行的事件 id（含条件不成立/效果非法而跳过者） */
  resolved: string[];
  /** 本次推进中条件成立且效果成功应用的事件 id */
  executed: string[];
  /** 本次推进中触发了但条件不成立/效果非法的事件 id 及原因 */
  skipped: { id: string; reason: string }[];
}

/**
 * 把逻辑时钟从“当前已处理集合”推进到 elapsed，顺序处理期间到期的全部事件。
 * 每项事件都在前项执行后的状态上判断条件；同刻先按优先级、再按稳定事件号。
 * 事件效果非法（数量越界等）时跳过该事件，但不回滚其它事件，且仍记为已处理。
 */
export function advanceTimeline(
  project: StoryProject,
  scene: Scene,
  state: StoryState,
  elapsed: number,
  alreadyResolved: string[],
  ctx: ConditionContext = buildContext(project),
): TimelineResult {
  const timing = sceneTiming(scene);
  const resolvedSet = new Set(alreadyResolved);
  const executed: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  let current = state;

  for (const event of sortedEvents(timing)) {
    if (event.at > elapsed) break;
    if (resolvedSet.has(event.id)) continue;
    resolvedSet.add(event.id);
    if (!isConditionMet(event.condition, current, ctx)) {
      skipped.push({ id: event.id, reason: '条件不成立' });
      continue;
    }
    try {
      current = applyEffectToState(project, current, event.effects, ctx);
      executed.push(event.id);
    } catch (err) {
      skipped.push({ id: event.id, reason: (err as Error).message });
    }
  }

  return {
    state: current,
    resolved: [...resolvedSet],
    executed,
    skipped,
  };
}

export interface ChoiceBlockReason {
  kind:
    | 'ending'
    | 'unknown-choice'
    | 'not-open-yet'
    | 'closed'
    | 'condition-false'
    | 'effect-invalid'
    | 'scene-mismatch';
  message: string;
}

/**
 * 判断在逻辑时刻 t、给定状态（通常是的场景事件处理后的状态）下能否执行某选择。
 * 返回 null 表示可以执行；否则返回不可选原因。预演与真实试玩共用此判定。
 */
export function choiceBlockReasonAt(
  project: StoryProject,
  scene: Scene,
  state: StoryState,
  choiceId: string,
  t: number,
  ctx: ConditionContext = buildContext(project),
): ChoiceBlockReason | null {
  if (state.sceneId !== scene.id) {
    return { kind: 'scene-mismatch', message: '状态不在当前场景' };
  }
  if (scene.ending) {
    return { kind: 'ending', message: '结局场景不提供选择' };
  }
  const choice = scene.choices.find((c) => c.id === choiceId);
  if (!choice) {
    return { kind: 'unknown-choice', message: '当前场景不存在该选择' };
  }
  const { openAt, closeAt } = choiceWindow(scene, choice);
  if (t < openAt) {
    return { kind: 'not-open-yet', message: `尚未开放：${openAt}ms 起才可执行（当前 ${t}ms）` };
  }
  if (t >= closeAt) {
    return { kind: 'closed', message: `已停止开放：${closeAt}ms 起不可执行（当前 ${t}ms）` };
  }
  if (!isConditionMet(choice.condition, state, ctx)) {
    return {
      kind: 'condition-false',
      message: `条件不成立：${choice.condition ? conditionToText(choice.condition) : '无条件'}`,
    };
  }
  try {
    applyChoice(project, state, choiceId, ctx, t);
  } catch (err) {
    return { kind: 'effect-invalid', message: `效果无法原子应用：${(err as Error).message}` };
  }
  return null;
}

/** 状态的完整序列化键：场景相同但背包/标记不同绝不归并 */
export function stateKey(state: StoryState): string {
  const inv = Object.keys(state.inventory)
    .sort()
    .map((k) => `${k}=${state.inventory[k]}`)
    .join(',');
  const flags = [...state.flags].sort().join(',');
  return `${state.sceneId}|${flags}|${inv}`;
}

export function cloneState(state: StoryState): StoryState {
  return {
    sceneId: state.sceneId,
    flags: [...state.flags],
    inventory: { ...state.inventory },
  };
}
