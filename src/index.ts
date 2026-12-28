// Public surface of netix-copilot.

export type { CopilotConfig, CopilotProviderProps, CopilotThreadActions } from './adapters/context'
export {
  CopilotProvider,
  DEFAULT_COPILOT_PERMISSION,
  useCopilotAdapters,
  useCopilotConfig,
  useCopilotEnabled,
  useCopilotEngine,
  useCopilotModelTier,
  useCopilotRegenerate,
  useCopilotRun,
  useCopilotSend,
  useCopilotState,
  useCopilotThreadActions,
} from './adapters/context'
export type {
  CopilotAdapters,
  CopilotChartRenderContext,
  CopilotLabels,
  CopilotMarkdownRenderContext,
  CopilotNotification,
  CopilotPageContext,
  CopilotPrompt,
  CopilotPromptContext,
  CopilotPromptTransform,
  CopilotThemeTokens,
  CopilotUser,
  TranslateFn,
} from './adapters/types'
export { buildScope } from './adapters/types'
export type { CopilotUrlState } from './adapters/url'
export { COPILOT_URL_PARAMS, copilotDeepLink } from './adapters/url'
export type { AgentCardProps } from './components/agent-card'
export { AgentCard } from './components/agent-card'
export type { AnswerActionsProps } from './components/answer-actions'
export { AnswerActions } from './components/answer-actions'
export type { AnswerBlocksProps } from './components/answer-blocks'
export { AnswerBlocks } from './components/answer-blocks'
export type { ApprovalCardProps } from './components/approval-card'
export { ApprovalCard } from './components/approval-card'
export type { ArtifactCardProps } from './components/artifact-card'
export { ArtifactCard } from './components/artifact-card'
export type { ComposerProps } from './components/composer'
export { Composer } from './components/composer'
export type { CopilotDockMode, CopilotDockProps } from './components/dock'
export { CopilotDock } from './components/dock'
export type { EmptyStateProps } from './components/empty-state'
export { EmptyState, SparkIcon } from './components/empty-state'
export type { HistoryRailProps } from './components/history-rail'
export { HistoryRail, ThreadsPopover } from './components/history-rail'
export type { LauncherProps } from './components/launcher'
export { Launcher } from './components/launcher'
export type { MarkdownProps } from './components/markdown'
export { Markdown, renderInline } from './components/markdown'
export type { MessageViewProps } from './components/message-view'
export { MessageView } from './components/message-view'
export type { ModelTierSelectorProps } from './components/model-tier-selector'
export { ModelTierSelector } from './components/model-tier-selector'
export type { NotificationSnapshot } from './components/notify'
export { useNotify } from './components/notify'
export type { CopilotPanelProps } from './components/panel'
export { CopilotPanel } from './components/panel'
export type { PlanTimelineProps } from './components/plan-timeline'
export { PlanTimeline } from './components/plan-timeline'
export type { ReasoningTraceProps } from './components/reasoning-trace'
export { ReasoningTrace } from './components/reasoning-trace'
export type { ResultTableProps } from './components/result-table'
export { ResultTable } from './components/result-table'
export type { RunBadgesProps } from './components/run-badges'
export { RunBadges } from './components/run-badges'
export { TierMenu, UsageMeter } from './components/run-menu'
export type { GlyphKind, StatusGlyphProps } from './components/status-glyph'
export { StatusGlyph } from './components/status-glyph'
export type { StepRowProps } from './components/step-row'
export { StepRow } from './components/step-row'
export type { ThreadListProps } from './components/thread-list'
export { ThreadList } from './components/thread-list'
export { ToastHost } from './components/toast-pill'
export { formatDuration, toolLabel } from './components/trace-labels'
export type { UsageFooterProps } from './components/usage-footer'
export { UsageFooter } from './components/usage-footer'
export type {
  CopilotEngineOptions,
  CopilotEngineState,
  CopilotLogger,
  CopilotSendOptions,
  CopilotTurnView,
  OnlineSource,
} from './runtime/engine'
export { CopilotEngine } from './runtime/engine'
export { isRunActive, isRunFinished } from './runtime/run-store'
export type {
  AgenticEndpoints,
  AgenticIdentity,
  AuthTokenProvider,
  ConsumeRunOptions,
  CopilotFetch,
  CopilotTransport,
  CopilotTransportConfig,
  CreatedTurn,
  HttpConfig,
  RunCursor,
  SseEndpoints,
  SseTransportConfig,
  ThreadPatch,
  TransportMode,
  TransportName,
} from './transport'
export {
  AgenticTransport,
  AutoTransport,
  CopilotHttpError,
  createTransport,
  DEFAULT_AGENTIC_ENDPOINTS,
  DEFAULT_SSE_ENDPOINTS,
  isResourceError,
  isRouteMissing,
  NotStreamableError,
  SseTransport,
  StreamInterruptedError,
} from './transport'
export type * from './types'
export { COPILOT_EVENT_NAMES, MODEL_TIERS, modelTierMetadata } from './types'
export type { TranslateVars } from './ui/i18n'
export { COPILOT_STRINGS, createFallbackTranslate, interpolate } from './ui/i18n'
export { COPILOT_CSS, COPILOT_STYLE_ELEMENT_ID, injectCopilotStyles } from './ui/styles'
export { hostVariableTheme, themeToCssVars } from './ui/theme'
export type { CopilotZIndexLayer } from './ui/z-index'
export { COPILOT_Z_INDEX, COPILOT_Z_INDEX_NOTES } from './ui/z-index'
