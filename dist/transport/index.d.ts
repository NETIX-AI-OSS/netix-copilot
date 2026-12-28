import type { AgenticEndpoints, AgenticIdentity } from './agentic-transport';
import type { HttpConfig } from './http';
import type { SseEndpoints } from './sse-transport';
import type { CopilotTransport, TransportMode } from './types';
export interface CopilotTransportConfig extends HttpConfig {
    transport?: TransportMode;
    sseEndpoints?: Partial<SseEndpoints>;
    agenticEndpoints?: Partial<AgenticEndpoints>;
    getIdentity?: () => AgenticIdentity | undefined;
    maxTokens?: number;
    pollIntervalMs?: number;
    maxPollIntervalMs?: number;
    sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
    conversationSurface?: 'web' | 'mobile' | 'embed' | 'api';
}
export declare function createTransport(config: CopilotTransportConfig): CopilotTransport;
export type { AgenticEndpoints, AgenticIdentity } from './agentic-transport';
export { AgenticTransport, DEFAULT_AGENTIC_ENDPOINTS } from './agentic-transport';
export { AutoTransport } from './auto-transport';
export type { AuthTokenProvider, CopilotFetch, HttpConfig } from './http';
export { CopilotHttpError, isResourceError, isRouteMissing } from './http';
export type { RunCursor } from './run-diff';
export type { SseEndpoints, SseTransportConfig } from './sse-transport';
export { DEFAULT_SSE_ENDPOINTS, SseTransport } from './sse-transport';
export type { ConsumeRunOptions, CopilotTransport, CreatedTurn, ThreadPatch, TransportMode, TransportName, } from './types';
export { NotStreamableError, StreamInterruptedError } from './types';
