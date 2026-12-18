export type Trigger = 'click' | 'idle' | 'social.poke' | 'social.message' | 'dsh.start' | 'dsh.tool' | 'dsh.success'
  | 'dsh.search' | 'dsh.uncertain' | 'dsh.search-error';
export type TailMotion = 'tap' | 'sweep' | 'secret' | 'radar' | 'scratch' | 'facepalm' | 'question';
/** Position in the pet viewport, normalized to [0, 1]. Never a desktop coordinate. */
export interface PointerTarget { x: number; y: number }
export type MotionEvent = { type: 'preview'; id: string } | { type: 'click'; id?: string; pointer?: PointerTarget }
  | { type: Exclude<Trigger, 'click'> };
export type Curve = readonly (readonly [progress: number, value: number])[];
export interface RootMotion {
  durationMs: number;
  tail?: TailMotion;
  tracks: Partial<Record<'px'|'py'|'rx'|'ry'|'rz'|'sx'|'sy'|'sz', Curve>>;
}
export type Body = { kind: 'proc'; procedure: string }
  | { kind: 'clips'; clips: string[]; fallbackProc?: string }
  | { kind: 'combo'; clips: string[]; lift: string; fallbackProc: string };
export interface Recipe {
  body: Body;
  expression?: { key: 'CloseEye'; startMs?: number; holdMs: number | 'body' };
}
export interface ActionDefinition {
  id: string;
  name: string;
  desc?: string;
  pool: 'click' | 'idle';
  triggers: Trigger[];
  meows?: readonly string[];
  weight: number;
  cooldownMs: number;
  clickBias?: 'curious' | 'repeated';
  restful?: boolean;
  recipe: Recipe;
  overrides?: Partial<Record<Trigger, Recipe>>;
  css: { className: string; animationName: string };
}
export interface MotionLibrary {
  version: 1;
  actions: ActionDefinition[];
  procedures: Record<string, RootMotion>;
}
export interface Capabilities {
  backend: '3d' | '2d';
  ready: boolean;
  generation: number;
  clipKeys: readonly string[];
}
export type PlaybackPlan = {
  actionId: string;
  pointer?: PointerTarget;
  source: Trigger | 'preview';
  priority: number;
  generation: number;
} & ({ backend: '2d'; css: ActionDefinition['css']; tail?: TailMotion }
  | { backend: '3d'; clips: string[]; procedure?: RootMotion; expression?: Recipe['expression'] });
export type PlaybackEnd = { playId: number; status: 'completed' | 'cancelled' | 'failed'; reason?: string };
export type RejectReason = 'invalid' | 'not-ready' | 'hidden' | 'frozen' | 'disabled' | 'suppressed' | 'priority' | 'cooldown' | 'unavailable';
export type DispatchResult = { accepted: false; reason: RejectReason }
  | { accepted: true; playId: number; actionId: string; finished: Promise<PlaybackEnd> };
export interface MotionPlayer {
  capabilities(): Capabilities;
  start(plan: PlaybackPlan, playId: number): Promise<PlaybackEnd>;
  cancel(playId: number, reason: string): boolean;
  dispose(): void;
}
export interface MotionContext {
  configured: boolean;
  enabledActions: string[] | null;
  enabledIdles: string[] | null;
  busy: boolean;
  hidden: boolean;
  frozen: boolean;
  reduced: boolean;
  dnd: boolean;
  gesture: 'drag' | 'rotate' | null;
  current: PlaybackPlan | null;
  capabilities: Capabilities;
}

export type ResolvedRecipe = Pick<Extract<PlaybackPlan, { backend: '3d' }>, 'clips' | 'procedure' | 'expression'>
  | { css: ActionDefinition['css']; tail?: TailMotion };
export interface ActionRegistry {
  readonly issues: readonly string[];
  get(actionId: string): ActionDefinition | undefined;
  list(pool: ActionDefinition['pool']): ActionDefinition[];
  candidates(trigger: Trigger): ActionDefinition[];
  resolve(actionId: string, trigger: MotionEvent['type'], capabilities: Capabilities): ResolvedRecipe | null;
}
export interface ActionDirector {
  decide(event: MotionEvent, context: MotionContext): { plan: PlaybackPlan } | { reason: RejectReason };
  commit(plan: PlaybackPlan): void;
  reset(): void;
}
export type MotionSnapshot = Pick<MotionContext, 'busy' | 'gesture' | 'configured' | 'hidden' | 'frozen'> & {
  playId?: number;
  actionId?: string;
  source?: MotionEvent['type'];
};
export interface MotionRuntime {
  dispatch(event: MotionEvent): DispatchResult;
  cancel(playId: number, reason?: string): boolean;
  updateContext(patch: Partial<Omit<MotionContext, 'current' | 'gesture' | 'capabilities'>>): void;
  setGesture(gesture: MotionContext['gesture']): void;
  dragPulse(): void;
  invalidate(reason: string): void;
  snapshot(): MotionSnapshot;
  dispose(): void;
}
