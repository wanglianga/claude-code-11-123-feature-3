// 互动故事工程的核心数据模型。
// 设计原则：一切逻辑都是声明式数据（条件 AST + 效果列表），不存在任何可执行脚本。

export type ItemId = string;
export type FlagId = string;
export type SceneId = string;
export type ChoiceId = string;

/** 物品声明：整数数量，带显式上限 */
export interface ItemDef {
  id: ItemId;
  name: string;
  /** 声明式整数上限，必须为正整数；运行时数量恒满足 0 <= n <= max */
  max: number;
}

/** 布尔标记声明 */
export interface FlagDef {
  id: FlagId;
  name: string;
}

/**
 * 条件 AST —— 仅允许三种原子与三种组合：
 *  - flag：布尔标记为真
 *  - cmp ：物品数量与整数常量比较
 *  - and / or / not：与或非
 * 不含变量引用、函数调用或任何脚本，也不读取墙钟。
 */
export type Condition =
  | { kind: 'flag'; flag: FlagId }
  | { kind: 'cmp'; item: ItemId; op: CompareOp; value: number }
  | { kind: 'and'; children: Condition[] }
  | { kind: 'or'; children: Condition[] }
  | { kind: 'not'; child: Condition };

export type CompareOp = '>=' | '<=' | '==' | '>' | '<';

/** 单次物品增减操作；同一物品可出现多次，应用前先合计 */
export interface ItemOp {
  item: ItemId;
  delta: number;
}

/** 原子效果：物品增减 + 标记置真/置假，全部声明式 */
export interface Effect {
  itemOps: ItemOp[];
  setFlags: FlagId[];
  clearFlags: FlagId[];
}

export interface Choice {
  id: ChoiceId;
  text: string;
  /** null 表示无条件选项 */
  condition: Condition | null;
  effects: Effect;
  target: SceneId;
  /**
   * 限时场景内：开始开放 / 停止开放的逻辑毫秒，均以“进入本次场景”为 0 点。
   * 开放区间为左闭右开 [openAt, closeAt)。非限时场景忽略这两个字段。
   * 缺省 openAt = 0，缺省 closeAt = 场景时限。
   */
  openAt?: number;
  closeAt?: number;
}

/**
 * 限时场景中的定时事件：
 * - at 为相对进入时刻的正整数毫秒期限；
 * - 同一时刻先按 priority 升序、再按稳定事件号 seq 升序处理；
 * - 每项事件都在“前一项事件执行后的状态”上判断条件；
 * - 条件成立则整体原子应用 effects；不成立或效果非法则跳过（事件仍视为已到期执行）。
 */
export interface TimedEvent {
  id: string;
  /** 稳定事件号，同一场景内不应重复 */
  seq: number;
  /** 相对进入时刻的正整数毫秒期限 */
  at: number;
  /** 作者优先级，数值小者先处理 */
  priority: number;
  text: string;
  condition: Condition | null;
  effects: Effect;
}

export interface SceneTiming {
  /** 场景时限，非负整数逻辑毫秒 */
  duration: number;
  events: TimedEvent[];
}

export interface Scene {
  id: SceneId;
  title: string;
  text: string;
  x: number;
  y: number;
  /** 结局场景：不再提供任何可执行选择 */
  ending: boolean;
  choices: Choice[];
  /** 存在即为限时场景；逻辑时间以进入本次场景为 0 点 */
  timing?: SceneTiming | null;
}

export interface StoryProject {
  format: 'branchwork-story/v1';
  id: string;
  title: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  startSceneId: SceneId | null;
  items: ItemDef[];
  flags: FlagDef[];
  initialInventory: Record<ItemId, number>;
  initialFlags: FlagId[];
  scenes: Scene[];
}

/** 完整玩家状态：当前场景 + 布尔标记集合 + 各物品数量（不含逻辑时钟） */
export interface StoryState {
  sceneId: SceneId;
  flags: FlagId[];
  inventory: Record<ItemId, number>;
}

/**
 * 玩家在限时场景中的逻辑时钟。逻辑毫秒为非负整数，可暂停、可手动推进。
 * generation 为“本次进入”的代次；离开场景会取消本代次尚未发生的事件，
 * 重新进入另开代次。旧代次的迟到回调不得影响新代次或其它场景。
 */
export interface TimedRuntimeState {
  sceneId: SceneId;
  generation: number;
  elapsed: number;
  duration: number;
  /** 本代次已经处理（无论条件是否成立）的事件 id */
  resolved: string[];
  paused: boolean;
}

/** 存档里随玩家状态一起保存的限时时钟，保留剩余时间、代次与已执行集合 */
export interface TimedSaveData {
  sceneId: SceneId;
  generation: number;
  elapsed: number;
  duration: number;
  resolved: string[];
  paused: boolean;
}

/** 发布快照：不可变，草稿再怎么改都不影响已发布作品 */
export interface StorySnapshot {
  format: 'branchwork-snapshot/v1';
  snapshotId: string;
  projectId: string;
  title: string;
  publishedAt: string;
  version: number;
  /** 对工程内容计算的哈希，存档据此绑定快照 */
  contentHash: string;
  project: StoryProject;
}

/** 玩家走的一步（用于回放与存档历史） */
export interface PlayStep {
  sceneId: SceneId;
  choiceId: ChoiceId;
  choiceText: string;
  /** 在旧状态下求值的条件 */
  conditionText: string | null;
  conditionPassed: boolean;
  /** 实际生效的效果摘要 */
  effectTexts: string[];
  nextSceneId: SceneId;
  /** 限时场景内做出该选择时的逻辑毫秒 */
  atMs?: number;
}

/** 存档：绑定作品快照 + 完整玩家状态；限时场景另存时钟 */
export interface SaveSlot {
  format: 'branchwork-save/v1';
  saveId: string;
  snapshotId: string;
  projectId: string;
  contentHash: string;
  storyTitle: string;
  label: string;
  savedAt: string;
  state: StoryState;
  history: PlayStep[];
  timed?: TimedSaveData | null;
}

/** 验证搜索产出的路线一步 */
export interface RouteStep {
  sceneId: SceneId;
  choiceId: ChoiceId;
  choiceText: string;
  conditionText: string | null;
  effectTexts: string[];
  nextSceneId: SceneId;
}

export type SearchAlgorithm = 'BFS' | 'IDDFS';

export interface SearchStats {
  algorithm: SearchAlgorithm;
  /** 累计展开的状态数 */
  expanded: number;
  /** 搜索过程中同时保存的峰值状态数 */
  peakStored: number;
  /** 去重后见过的完整状态数 */
  visitedStates: number;
  depthReached: number;
  budget: number;
  budgetUsed: number;
  /** 因预算耗尽而提前停止 */
  truncated: boolean;
  /** IDDFS 每个深度限制轮次的展开数（展示重复走浅层的代价）；BFS 为空 */
  depthRounds: number[];
}

export interface SearchResult {
  reachable: boolean;
  truncated: boolean;
  depth: number | null;
  route: RouteStep[] | null;
  stats: SearchStats;
  message: string;
}

export interface ValidationIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  sceneId?: SceneId;
  choiceId?: ChoiceId;
}
