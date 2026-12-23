# Sessions, streams, and recovery

A gateway session key, provider conversation ID, stream ID, and server run ID
identify different things. Use the returned `sessionKey` as `conversationId` in
subsequent gateway turns and as `id` in session reads. Task cancellation and
steering use the server run ID. Display names are not authenticated identities.

## Acceptance and completion

`client.stream` returns a `TurnStream` immediately. Await its `accepted` promise
to learn the server run ID and optional session key before the final answer:

```ts
import type { AskResult } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { StreamAccepted } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { TurnStream } from 'nexa-transport/stream';

const turn: TurnStream = client.stream({
    conversationId: sessionKey,
    message: 'Inspect the workspace',
});
const accepted: StreamAccepted = await turn.accepted;
console.log(accepted.runId, accepted.sessionKey);
for await (const event of turn) {
    console.log(event);
}
const result: AskResult = await turn.result;
console.log(result.text, result.finishReason, result.incompleteReason);
```

The terminal result can arrive before buffered events have been consumed. Consume
events promptly and handle errors from both iteration and `result`. A normal
generation stop is separate from verified task completion: inspect
`incompleteReason`, and validate any requested application data separately.

A `tool-forming` status reports that the model is preparing a tool call. Nexa
can coalesce successive previews into one status. Use the tool start and finish
events for call identity and public results.

A `compacted` event reports `droppedMessages`. Its `summary` field is empty on
current gateways. Older gateways can send internal context there. Use the
message count for any conversation maintenance indicator.

`tool-progress` reports a status, fraction, or terminal update for its `call.id`.
It can carry the resolved tool name for a deferred call. Keep display arguments
from `tool-start` and merge subsequent updates by call ID. If progress arrives
first, create the activity at that point and fill in details from the start or
finish event when available.

Tool arguments in Chat events are presentation data. Search and page cards get
their query or destination, file cards get their paths and bounded change
inputs, and terminals get their command. Tools without an argument display can
carry an empty input object. Use the call ID and name for attribution and the
result status, label or public error for the outcome.

When a live viewer has received the exact display arguments in a tool start, a
matching `tool-finish` can carry just the call ID and tool identity. Apply its
result, status, and duration to the existing card while keeping the start's
display arguments. A deferred call can identify its tool as
`{ name: "tool_call", input: { name: "browser_search" } }`. A viewer that
joins after the start can receive the complete public call with its finish.

File-change cards retain the bounded edit text from `tool-start`. A matching
`tool-finish` can omit that text and carry only the file identity and result.
Keep the start record when applying the completion, including after reconnect.

Delegated worker activity uses a native event with `source: "worker"` and
`data: { workerId, event }`. The child `event` uses the ordinary public turn
event shape, including tool status and error summaries. Current gateways remove
internal fields from the worker envelope on live delivery and history replay.
For compatibility with older history, ignore incomplete worker notices and
continue consuming the parent stream.

Design write completions can carry a `summary` with the saved document `id` and
`name` in their result content. The design editor loads the document separately.
Starting a design creation can report `id` and `commandId` for matching its commit.
Bound design inspections can carry `{ kind: "design-inspection", id }` with an
optional `name` in their result `display`. Legacy replay can place the same
receipt as JSON text in `content`. Use it with the matching call's document ID.

`cancel()` requests cancellation for this run. Abort signals and breaking an
unfinished iterator also cancel. `steer(message)` submits a text correction to
this exact active run; see [steering](steering.md). `detach()` releases this local
view and rejects its iterator/result without cancelling accepted server work.

Only these explicit stops and `turnTimeoutMs` cancel a run. A reader that leaves more than
`maxBufferedEvents` events or `maxBufferedBytes` bytes unread gets a `TransportError` with code
`limit` from its iterator; the run goes on, `result` still settles with its end, and the missed
events are in the saved history (`resumeSession`, `readHistory`). Events of a kind this version
cannot read are skipped. An end it cannot read rejects `result` with code `protocol`: the reply is
complete on the server, and an updated client shows it.

Disconnected accepted work can continue while Nexa is running. This does not
promise that active chat turns survive a server shutdown.

## Restore a conversation

Protocol v2 returns `sessions.files` as a page with `files`, `revision` and
`nextCursor`. Each page contains at most 128 descriptors and 512 KiB of encoded
metadata. `client.filePages(id, options)` iterates these pages without retaining
the entire directory. `client.listSessionFiles(id, options)` explicitly collects
complete metadata; `resumeSession` uses it. No helper downloads file bodies.

Every continuation checks the same source revision. A concurrent archive change
invalidates the cursor. Complete-array recovery discards partial results and
restarts at most twice, only for the gateway's tagged source-change error.
Older protocol clients must upgrade with the gateway and Chat bundle.

Keep the session key in application storage scoped to the signed-in account.
`resumeSession(sessionId)` subscribes and reads messages, active tasks, and saved
file metadata. With `supportsSessionHistory`, its optional `history` contains the
complete presentation journal, including reasoning, tools, worker events,
attachments, and terminal outcomes. Reading a session does not repeat user input.
Current gateways return the retained chat messages and any verbatim recovered
user messages from `sessions.messages`. Internal context summaries are omitted.

`sessions.list` returns parent conversations. Delegated model transcripts remain
stored for recovery and carry `parentSessionId`; older reserved `sub-agent-…`
sessions are also excluded from the chat list. Worker presentation events are
archived under the parent conversation.

For a chat view, request `sessions.transcript` with `compact: true` and
`excludeWorkers: true` to load parent content and the worker roster without full
worker transcripts. The response confirms this with `excludesWorkers: true`.
When the user opens a worker panel, request the same parent `id` with
`compact: true`, `streamId`, and `workerId` instead. Preserve these selectors and
`sourceEndCursor` across subsequent pages. The parent ownership check applies
to every page. The history returned to clients retains public tool activity and
errors while keeping unfinished arguments in the execution pipeline.

`readHistory` returns journal records only. `readHistorySnapshot` also returns
the complete decimal-string byte boundary for incremental catch-up, and the saved
lines it withheld because they failed validation (`unreadable`, `unreadableCount`).
A withheld line's content is never returned; show that part of the conversation
is missing rather than failing the whole read:

```ts
import type { SavedHistorySnapshot } from 'nexa-transport';

if (client.supportsSessionHistory) {
    const first: SavedHistorySnapshot = await client.readHistorySnapshot(sessionKey);
    const later: SavedHistorySnapshot = await client.readHistorySnapshot(
        sessionKey,
        first.endCursor,
    );
    console.log(first.records, later.records, later.endCursor);
}
```

The optional third argument pins `endCursor` to a particular snapshot. Preserve
the exact returned cursor. Reconcile by stable record IDs and keep original
journal order; live events can overlap the saved read. Do not place an old tool
call at the newest position merely because its progress or result arrived later.

With `supportsSessionHistoryUpdates`, `EventName.SessionHistory` announces durable
append ranges for subscribed sessions. Register listeners before subscribing,
read the initial journal after subscription, and serialize catch-up reads. If a
notification arrives during a read, catch up again afterward. Reconnect and
`onSequenceGap` also require reconciliation; the SDK does not replay missing
events. Remove listeners and unsubscribe when the view closes.

## Saved files and metadata-only delivery

`resumeSession().files` and `Method.SessionsFiles` return metadata only. They do
not trigger file downloads or `onAttachment`. Render attachment cards from their
IDs, filenames, MIME types, and sizes. Download bytes only for a selected file:

```ts
import type { ReceivedAttachment } from 'nexa-transport';

declare const attachmentId: string;
const controller: AbortController = new AbortController();
const file: ReceivedAttachment = await client.downloadSessionFile(
    sessionKey,
    attachmentId,
    controller.signal,
);
const blob: Blob = new Blob([file.data], { type: file.mimeType });
console.log(file.filename, blob.size);
```

This helper matches both session and attachment IDs and returns original bytes
through authenticated binary delivery. `Method.SessionsDownload` is the lower
level alternative that delivers through `onAttachment`. Keep a successful
attachment handler while using binary delivery, including detached turns; receipt
is acknowledged after handlers finish. Avoid downloading every ZIP/PDF on resume.
Applications may explicitly request visible image/video previews and own their
Blob URL cleanup.

History lookahead uses at most two concurrent reads per client. The gateway queues
busy archive reads and reserves separate capacity for file transfers. The SDK
retries only overload tagged `conversation-lookup-busy`, within the original
request deadline; authorization, quotas and transfer failures are not replayed.
Custom transcript consumers can use `SessionArchiveRequests.call` from
`nexa-transport/archive-requests` for the same behavior.

Downloads allow ten minutes overall, including queueing. Their 60-second idle
timer starts with the first byte progress event, so waiting for a transfer slot
does not report a stalled transfer. Cancellation stops waiting, retries and file
listeners together.

Set `ClientOptions.client.metadataOnlyAttachments: true` to request metadata-only
live delivery on gateways supporting that handshake field. Saved metadata still
requires explicit download for bytes. Default live delivery uses `onAttachment`.
Neither mode makes the SDK an artifact renderer or preview downloader.

## Reconnection and account changes

Established connections reconnect with bounded jittered exponential backoff,
unless `reconnect: false` is set. A ticket `tokenProvider` runs once per socket
attempt to obtain a fresh single-use ticket. Event/attachment listeners survive,
and successful session subscriptions and supported binary read watches restore.
Outstanding calls and streams reject. Mutations, microphone frames, and user
messages are never automatically repeated.

Use `onClose` for interrupted UI/audio state and `onReconnect` to refresh history
and tasks. `close()` permanently disposes the client and stops retries. Close the
previous account's client, remove its subscriptions, and clear its private view
state when switching accounts. See [client API](client.md) for exact options and
[memory ownership](memory.md) for application cleanup responsibilities.
