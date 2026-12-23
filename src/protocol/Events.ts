import type { AgileChanged } from 'nexa-protocol/agile/interface/AgileView.js';
import type { SessionHistoryData } from 'nexa-protocol/gateway/HistoryTypes.js';
import type {
    ApprovalRequestedData,
    ApprovalResolvedData,
    SessionMessageData,
    TurnEndData,
    TurnEventData,
    ToolSitesData,
} from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { ChangedData, ConnectChallengeData } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { MeetEventData } from 'nexa-protocol/meet/MeetEvents.js';
import type { VoiceCallEvent } from 'nexa-protocol/voice/VoiceCallTypes.js';
import type { AttachedEnvironmentRequestData } from 'nexa-protocol/environments/AttachedEnvironmentTypes.js';
import * as validators from 'nexa-protocol/schema/Validators.js';
import type { Validator } from 'nexa-protocol/schema/Validators.js';
/** The gateway's catalogued event names. */
export const EventName = {
    Challenge: 'connect.challenge',
    TurnEvent: 'turn.event',
    ToolSites: 'tool.sites',
    TurnEnd: 'turn.end',
    SessionMessage: 'session.message',
    SessionHistory: 'session.history',
    SessionPlanning: 'session.planning',
    ApprovalRequested: 'approval.requested',
    ApprovalResolved: 'approval.resolved',
    JobsChanged: 'jobs.changed',
    AgentsChanged: 'agents.changed',
    VoiceAudio: 'voice.audio',
    VoiceEvent: 'voice.event',
    /** A change in a meeting this connection is in, or waits for. */
    MeetEvent: 'meet.event',
    Shutdown: 'gateway.shutdown',
    /** One operation for an environment this connection attached; answer with `environments.respond`. */
    EnvironmentRequest: 'environment.request',
} as const;
/** PCM16 voice frame delivered by Nexa. */
export interface VoiceAudio {
    /** Active server voice call. */
    readonly callId: string;
    /** Base64 PCM16 bytes. */
    readonly pcm: string;
    /** Audio sampling rate. */
    readonly sampleRate: number;
}
/** Identifies the originating voice call. */
export interface VoiceIdentity {
    readonly callId: string;
}
/** Typed voice status or transcript. */
export type VoiceEvent = VoiceCallEvent & VoiceIdentity;
/** Server shutdown notice. */
export interface Shutdown {
    readonly reason: string;
}
/** Exact payload associated with each event name. */
export interface EventMap {
    readonly 'connect.challenge': ConnectChallengeData;
    readonly 'turn.event': TurnEventData;
    readonly 'tool.sites': ToolSitesData;
    readonly 'turn.end': TurnEndData;
    readonly 'session.message': SessionMessageData;
    readonly 'session.history': SessionHistoryData;
    readonly 'session.planning': AgileChanged;
    readonly 'approval.requested': ApprovalRequestedData;
    readonly 'approval.resolved': ApprovalResolvedData;
    readonly 'jobs.changed': ChangedData;
    readonly 'agents.changed': ChangedData;
    readonly 'voice.audio': VoiceAudio;
    readonly 'voice.event': VoiceEvent;
    readonly 'meet.event': MeetEventData;
    readonly 'gateway.shutdown': Shutdown;
    readonly 'environment.request': AttachedEnvironmentRequestData;
}
const eventValidators: Readonly<Record<keyof EventMap, Validator>> = {
    'connect.challenge': validators.challenge,
    'turn.event': validators.turnEvent,
    'tool.sites': validators.toolSites,
    'turn.end': validators.turnEnd,
    'session.message': validators.sessionMessage,
    'session.history': validators.sessionHistory,
    'session.planning': validators.sessionPlanning,
    'approval.requested': validators.approvalRequested,
    'approval.resolved': validators.approvalResolved,
    'jobs.changed': validators.changed,
    'agents.changed': validators.changed,
    'voice.audio': (value: unknown): boolean =>
        isRecord(value) &&
        typeof value['callId'] === 'string' &&
        typeof value['pcm'] === 'string' &&
        typeof value['sampleRate'] === 'number' &&
        Number.isSafeInteger(value['sampleRate']) &&
        value['sampleRate'] > 0,
    'voice.event': (value: unknown): boolean =>
        isRecord(value) && typeof value['callId'] === 'string' && validators.voice(value),
    'meet.event': validators.meet,
    'gateway.shutdown': (value: unknown): boolean =>
        isRecord(value) && typeof value['reason'] === 'string',
    'environment.request': validators.environmentRequest,
};
/**
 * Events that announce saved state, so a client that cannot read one refreshes instead. A turn event
 * is not among them: its saved copy follows the same contract, and a run can send very many.
 */
export const savedStateEvents: ReadonlySet<string> = new Set<keyof EventMap>([
    'turn.end',
    'session.message',
    'session.history',
    'session.planning',
    'approval.requested',
    'approval.resolved',
    'jobs.changed',
    'agents.changed',
]);
/** Narrows an external payload using the validator for its catalogued event. */
export function isEventData<E extends keyof EventMap>(name: E, data: unknown): data is EventMap[E] {
    return Object.hasOwn(eventValidators, name) && eventValidators[name](data);
}
/** Narrows only at the incoming JSON boundary. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
