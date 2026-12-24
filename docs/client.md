# Client API

Import `NexaClient` from `nexa-transport`, `EventName` from `nexa-transport/events` and `NexaMedia` from `nexa-transport/media`. The method catalog `Method` and every request, response and event type come from the `nexa-protocol` package, at the module that declares them: `nexa-protocol/gateway/Method.js`, `nexa-protocol/gateway/ProtocolTypes.js` and so on.

## NexaClient

| Member                                       | Contract                                                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NexaClient.connect(options)`                | Returns `Promise<NexaClient>` after socket connection, challenge, negotiation, and authentication. Throws if connection/authentication fails.                |
| `client.hello`                               | Validated `HelloOk`: protocol versions, server connection ID, capabilities, identity/scopes, policy, and limits.                                             |
| `client.connected`                           | Whether the client remains connected.                                                                                                                        |
| `client.call(Method.Name, params, options?)` | Typed `Promise<ResultOf<method>>`. Parameters and results are validated. Raw method strings and `Method.Connect` are excluded from this API.                 |
| `client.stream(params, options?)`            | Starts `AgentStream` and returns `TurnStream`. Accepts the stream parameters, including message, optional conversation, attachments, and optional stream ID. |
| `client.on(EventName.Name, listener)`        | Registers a validated typed event listener; returns unsubscribe.                                                                                             |
| `client.onEvent(listener)`                   | Registers a raw gateway-envelope listener, including future event names; returns unsubscribe.                                                                |
| `client.onSequenceGap(listener)`             | Reports `{ expected: bigint, received: bigint }`; returns unsubscribe. Refresh state when a gap matters.                                                     |
| `client.onClose(listener)`                   | Reports the connection-ending error; returns unsubscribe. A listener registered after failure is called immediately.                                         |
| `client.reconnecting`                        | Whether an interrupted connection is waiting for or performing another handshake.                                                                            |
| `client.onReconnect(listener)`               | Reports restored authentication/subscriptions; returns unsubscribe. Refresh saved state here.                                                                |
| `client.close()`                             | Idempotent close; rejects pending requests and terminates active stream consumers.                                                                           |

`client.onAttachment(listener)` delivers `ReceivedAttachment` records with `Uint8Array<ArrayBuffer>` data, filename, MIME type, delivery ID, and optional stream/session IDs. Subscribe before starting a request; the returned function unsubscribes. Each hello declares `acceptsAttachments` from whether an attachment handler is registered at that moment, so pass `ClientOptions.onAttachment` to declare it from the first connection; a handler added after connecting counts from the next reconnect. A client that declares false gets each file's workspace path instead of the file. Binary files are separate from JSON events and are not retained by the client. A handler may return `Promise<void>`; the SDK acknowledges receipt only after handlers complete. Throw or reject on handling failure. Missing handlers send a failure acknowledgment. Receipt does not confirm that a human viewed the file.

`client.onAudio(listener)` delivers `ReceivedAudio` records with `callId`, `sampleRate`, and raw PCM16 `data`. `client.sendAudio(callId, data, options?)` sends a PCM16 byte array and returns the typed `VoiceAudio` RPC result. Both received types are exported from `nexa-transport`.

`client.uploadData(blob, filename, options)` returns the stored `ConversationDataFile`. `options` needs `target`, which is `{ context }` for an existing conversation or `{ create: id }` for a new one, and `requestId`, the identity of the file, which stays the same when it is sent again. `signal` withdraws the file and `onProgress(uploadedBytes: bigint, totalBytes: bigint)` counts acknowledged bytes; `onWaiting(waiting: boolean)` says whether the file waits its turn behind other files. It rejects with `DataUploadTargetRequired` when the person has to choose a destination first and with `DataUploadFailure` when the file did not arrive. `client.prepareUploads()` gets the upload pass ahead of time. Send returned IDs in `uploadedSources` alongside `conversationId`; the server checks them against the conversation's present destination. Upload itself makes no model call. See [large data uploads](../README.md#large-data-uploads).

`client.uploadWorkspaceFile(blob, { path, assignment, extractZip }, options)` stores a file in Files, or unpacks a ZIP there; `options` are those of `uploadData` without `target`. Files has turns of its own, so a file of a message never waits behind a folder.

`client.workspaceFileLink({ path, assignment })` returns an address at which the browser downloads a file of Files by itself, with its own resume. The address opens only with a cookie that this answer sets and no page can read, and has to be used within a minute. `client.workspaceFileLinkOpens(link)` tells whether the browser sends that cookie; when it does not, `client.readWorkspaceFile({ path, assignment }, { signal, onProgress })` reads the file into memory, up to `WORKSPACE_FILES.memoryBytes`, and goes on where a broken line stopped. `workspace.files.download` tells how a download stands.

An installed app states its own version in `ClientOptions.client.app`. A gateway that no longer works with that version refuses the hello with a `protocol` error, `retryable: false`, whose details carry `reason: 'app-too-old'` and the `minimum` version. The client does not reconnect after it.

There is no `client.ask()` convenience method. Use `client.call(Method.AgentAsk, ...)`.

### ClientOptions

Import `ClientOptions` and `CallOptions` as types from `nexa-transport/options`.

`tokenProvider` obtains a fresh one-time website ticket before each socket opens,
including reconnects. Tickets remain in memory; established sockets do not need
periodic renewal. The backend continues enforcing session expiry and revocation.
The provider cannot be combined with API keys, pairing or device credentials.

| Option               | Type                                                  | Behavior/default                                                                                             |
| -------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `url`                | `string`                                              | Required WebSocket URL. `http:`/`https:` are converted to `ws:`/`wss:`. Userinfo and fragments are rejected. |
| `apiKey`             | `string`                                              | Personal key, operator token, or paired-device credential. Cannot be empty when provided.                    |
| `tokenProvider`      | `() => Promise<string>`                               | Fresh single-use ticket per connection attempt, including reconnects.                                        |
| `reconnect`          | `boolean`                                             | Retry established connections with bounded backoff; true by default.                                         |
| `deviceId`           | `string`                                              | Stable installation identifier for device authentication.                                                    |
| `deviceName`         | `string`                                              | Display name during pairing.                                                                                 |
| `pairingCode`        | `string`                                              | Operator-issued one-time pairing code.                                                                       |
| `scopes`             | `readonly Scope[]`                                    | Requested subset of server-granted scopes.                                                                   |
| `client`             | `ClientIdentity`                                      | `{ id, version, platform }` sent in the handshake.                                                           |
| `onListenerError`    | `(error: Error) => void`                              | Receives exceptions thrown by application event callbacks.                                                   |
| `onAttachment`       | `(file: ReceivedAttachment) => void \| Promise<void>` | Attachment handler registered before the first hello, so it declares `acceptsAttachments`.                   |
| `connectTimeoutMs`   | `number`                                              | Connection and handshake deadline; 15,000 ms.                                                                |
| `requestTimeoutMs`   | `number`                                              | Default RPC deadline of 60 seconds, or 15 minutes for a recorded voice message.                              |
| `maxMessageBytes`    | `number`                                              | JSON frame limit; 16 MiB.                                                                                    |
| `maxPendingRequests` | `number`                                              | In-flight RPC ceiling; 64.                                                                                   |
| `maxActiveStreams`   | `number`                                              | Active streaming-turn ceiling, including acknowledged turns; 64.                                             |
| `signal`             | `AbortSignal`                                         | Cancels connection establishment. Use call/stream signals for subsequent operations.                         |

`ClientIdentity` also accepts `acceptsAttachments?: boolean`, which overrides the hello's handler-based declaration for an application that always handles files the agent sends, or never does. It also accepts `metadataOnlyAttachments?: boolean`. Setting it to true means the gateway never sends a delivered file's bytes over the WebSocket; fetch them from `client.downloadUrl(attachment)`, or with `downloadSessionFile` once that link has expired. It does not enable automatic previews or downloads.

`CallOptions` has `timeoutMs` and `signal`. Pass it as the third argument of `call`. It controls local waiting, not transactional rollback on the server.

## TurnStream

Import `TurnStream` as a type from `nexa-transport/stream` and `StreamOptions` from `nexa-transport/stream-options`.

| Member                            | Behavior                                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `streamId`                        | Client-chosen stream identifier.                                                                     |
| `result`                          | `Promise<AskResult>` settled by the terminal event, or rejected on error/cancellation.               |
| `for await (const event of turn)` | Consumes validated `WireTurnEvent` values with bounded buffering.                                    |
| `accepted`                        | `Promise<StreamAccepted>` with the server run ID and optional resolved session ID before completion. |
| `steer(message)`                  | `Promise<boolean>` for a correction to this exact active run; see [steering](steering.md).           |
| `detach()`                        | Releases the local iterator/result and listeners without cancelling accepted server work.            |
| `cancel()`                        | Requests cancellation using the server run ID and closes the local stream.                           |

Breaking out of the iterator cancels unfinished work. Consume the iterator and await `result` inside your application's error handling. A completed iterator does not replace checking the terminal result.

`StreamOptions` extends `CallOptions`:

| Option              | Default                                                             |
| ------------------- | ------------------------------------------------------------------- |
| `timeoutMs`         | Client RPC deadline, for stream-start acknowledgement               |
| `signal`            | None                                                                |
| `turnTimeoutMs`     | 3,600,000 ms for the entire turn. `null` disables the client timer. |
| `maxBufferedEvents` | 256 unread events; beyond them only the iterator ends               |
| `maxBufferedBytes`  | 8 MiB of unread JSON event data; beyond it only the iterator ends   |

## NexaMedia

| Static method              | Input                                                  | Result                                                                                                                  |
| -------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `image(blob, title?)`      | `Blob` with an image MIME type                         | `Promise<InboundAttachment>` with `type: 'image'`                                                                       |
| `video(blob, title?)`      | `Blob` with a video MIME type                          | `Promise<InboundAttachment>` with `type: 'video'`                                                                       |
| `videoFrame(blob, title?)` | Image `Blob`                                           | `Promise<InboundAttachment>` with `type: 'video-frame'`                                                                 |
| `document(blob, title?)`   | Document `Blob`                                        | `Promise<InboundAttachment>` with `type: 'document'`                                                                    |
| `nativeEvent(event)`       | `WireTurnEvent`                                        | Validated `NcapDelta`, or `null` for non-NCAP events. Reconstructs voice/video chunk bytes; throws on invalid payloads. |
| `bytes(value)`             | Protocol `JsonValue` containing contiguous byte values | `Uint8Array<ArrayBuffer>`; rejects invalid or oversized binary JSON.                                                    |
| `base64(bytes)`            | `Uint8Array`                                           | Base64 string.                                                                                                          |
| `model3d(blob, title?)`    | GLB/PLY `Blob`                                         | `Promise<InboundAttachment>` using the document carrier after header validation.                                        |
| `geometryFormat(file)`     | `{ data, mimeType }`                                   | `glb`, `ply`, or null; invalid declared GLB version/length throws.                                                      |
| `geometryBlob(file)`       | Validated GLB/PLY bytes and MIME type                  | `Blob`; throws for unsupported media.                                                                                   |
| `fromBase64(value)`        | Base64 string                                          | `Uint8Array<ArrayBuffer>`.                                                                                              |

Image, video, and frame encoders require a non-empty MIME type. `document` uses `File.name` (or an explicit title) to infer common document/data MIME types when `Blob.type` is empty, with `application/octet-stream` as the fallback. Inline size remains 1 byte through 300 MiB. They encode bytes without validating codecs, extracting archive contents, or transcoding. Browser `File` objects work because they extend `Blob`.

`NexaGeometry` and `MeshoptDecoder` are exported from the same media entry point. `NexaGeometry.text(prompt, options?)` returns agent-mediated `StreamParams`; `NexaGeometry.image(blob, options?)` returns `Promise<StreamParams>` for a PNG/JPEG reference bounded to 16 MiB. `GeometryOptions` accepts an unsigned 32-bit seed and 1–100 steps; `ImageGeometryOptions` additionally accepts resolution 512 or 1024. These helpers request tool execution and preserve normal tool policy. Rendering, archive extraction, and model-provider access remain application/host responsibilities.

## Voice helpers

For [saved chat voice notes](streaming-voice.md#saved-chat-voice-notes), use `NexaMedia.voiceNote(wav)` to encode a recording and `NexaMedia.readVoiceNote(message)` to validate the final transcript and playback metadata.

`startVoice(params?, options?)` returns the typed `VoiceStart` result. `startTranscription(options?)` opens a transcription-only call that detects the spoken language and never runs an agent turn. `startVoiceCompanion`, `updateVoiceCompanion`, `interruptVoiceCompanion` and `resolveVoiceAction` run a [voice companion](streaming-voice.md#voice-companion) call. `stopVoice(callId, options?)` returns the typed `VoiceStop` result. `sendAudio(callId, bytes, options?)` sends mono PCM16 with the negotiated binary carrier and base64 fallback. `onAudio` reports `ReceivedAudio`; `onTranscript` reports `ReceivedTranscript { callId, text, final }`. Subscribe before starting voice. A non-final transcript replaces the current hypothesis; a final transcript settles one utterance. The helpers do not acquire microphones, resample, or play sound. See [streaming voice](streaming-voice.md).

## Events

`EventMap` maps each `EventName` wire name to its payload type. `isEventData(name, value)` is exported from `nexa-transport/events` for validating external payloads against those types. Ordinary `client.on()` subscribers already receive validated data.

`GatewayEvent` and `SequenceGap` are exported types from `nexa-transport`. Raw event sequence numbers are bigint; convert explicitly when storing them as JSON.

For exact payload fields see [protocol types](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/protocol.md), especially `TurnEventData`, `TurnEndData`, `SessionMessageData`, `ApprovalRequestedData`, `ApprovalResolvedData`, `ChangedData`, and `VoiceCallEvent`. The event-only helper types are:

| Type            | Fields                                                               |
| --------------- | -------------------------------------------------------------------- |
| `VoiceAudio`    | `callId: string`, `pcm: string` (base64 PCM16), `sampleRate: number` |
| `VoiceIdentity` | `callId: string`                                                     |
| `VoiceEvent`    | `VoiceCallEvent` intersected with `VoiceIdentity`                    |
| `MeetEvent`     | `MeetEventData` from `nexa-protocol/meet/MeetEvents.js`              |
| `Shutdown`      | `reason: string`                                                     |

## Errors

Import `TransportError` and `TransportErrorCode` from `nexa-transport/errors`. `TransportError` extends `Error` with a `code`, optional `remote: WireError`, and optional `closeDetails: WebSocketCloseDetails`. For WebSocket disconnects, `closeDetails` preserves the numeric close code, reason, and `wasClean` flag; the error message includes the code and reason. Code 1006 means no normal close handshake was received, not a confirmed authentication failure.

| Code constant | Value        | Meaning                                   |
| ------------- | ------------ | ----------------------------------------- |
| `Closed`      | `closed`     | Closed connection/client                  |
| `Timeout`     | `timeout`    | A configured deadline expired             |
| `Aborted`     | `aborted`    | Cancellation or disconnected stream start |
| `Protocol`    | `protocol`   | Invalid or inconsistent protocol payload  |
| `Limit`       | `limit`      | Local buffering/message/request limit     |
| `Connection`  | `connection` | Socket establishment/transport failure    |
| `Remote`      | `remote`     | Server returned a typed RPC error         |

Local validation and media helpers can also throw native errors such as `TypeError` and `RangeError`. Do not assume every caught exception is a `TransportError`.

## Protocol exports

The gateway contract is the `nexa-protocol` package's, not this SDK's. `nexa-protocol/gateway/Method.js` exports `Method`, the runtime enum used for RPC dispatch, and `nexa-protocol/gateway/ProtocolTypes.js` exports `GatewayMethods`, `MethodName`, `ParamsOf<M>` and `ResultOf<M>`. Every other request, response and event type is exported by the module that declares it, and wire enums are const objects with a same-named type. The SDK validates every method boundary and event with the schema validators in `nexa-protocol/schema/`, retains extensible JSON payloads, and exposes the server's negotiated capabilities in `hello`. The [RPC reference](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/methods.md) and [protocol types](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/protocol.md) list every method and field.

## Reconnection and session recovery

Established connections reconnect automatically with jittered exponential delays from 250–500 ms up to 15–30 seconds. Initial connection failures reject directly. Set `ClientOptions.reconnect` to `false` to opt out. Protocol and application-handshake refusals stop retries; browsers may report failed HTTP upgrades only as generic network failures. `close()` cancels retries permanently. Issued pairing credentials replace the single-use code for subsequent connections.

`connected` becomes false during interruption. `reconnecting` indicates scheduled or active retries. `onClose(listener)` reports each interruption; `onReconnect(listener)` runs after authentication and session subscription restoration. Both return unsubscribe functions. Existing event and attachment listeners survive reconnect. In-flight calls and streams reject, and no mutation is automatically repeated.

`resumeSession(sessionId)` subscribes to the owned session and returns a typed `SessionSnapshot` containing `messages`, active `tasks`, and saved `files`, plus optional complete presentation `history` when `supportsSessionHistory` is true. Use it after reconnect or a page reload, with the session key saved by your application. The `files` array contains metadata only: resuming never downloads saved attachment bytes. Render file cards from that metadata and call `Method.SessionsDownload` only when the user requests a file; bytes then arrive through `onAttachment`. Keep ZIPs, PDFs and other documents lazy. Image/video previews may be requested explicitly by the UI.

`readHistory(sessionId)` returns validated journal records. `readHistorySnapshot(sessionId, cursor?, endCursor?)` returns `{ records, endCursor, unreadable, unreadableCount }`. A saved line that is not JSON, fails the protocol, has an unsafe timestamp or repeats an id is withheld from `records` and described in `unreadable` (line, reason, short id, the id before it; the first 64 of `unreadableCount`), so one bad line does not make the conversation unreadable; an incomplete line still rejects the read. Pass the previous complete `endCursor` as `cursor` for an incremental read. The optional third argument pins a fixed snapshot boundary. Cursors count bytes and stay decimal strings. `supportsSessionHistoryUpdates` gates durable append notifications for subscribed sessions. `downloadSessionFile(sessionId, attachmentId, signal?, progress?)` returns matching original `ReceivedAttachment` bytes through authenticated binary delivery. The optional progress callback receives `(receivedBytes, totalBytes)` for that saved file, excluding transport framing. Chunked transfers report incremental progress; unchunked transfers report completion. Downloads reject after 60 seconds without progress, release their local request, and can be retried. The overall deadline remains ten minutes. See [session recovery](sessions.md) for reconciliation and download ownership.

`readHistorySnapshot(sessionId, cursor?, endCursor?, signal?)` accepts an abort signal. Cancelling a view stops its queued and in-flight history pages and releases their request capacity without closing the shared connection.

### Memory ownership

Consume a turn's events as they arrive. Breaking out of iteration drops unread events and cancels a running turn; `await turn.cancel()` also drops buffered events after a turn has completed. Normal completion preserves unread events until they are consumed, explicitly cancelled, or the turn becomes unreachable. Use `client.call(Method.AgentAsk, ...)` when only the final result is needed.

Pending RPCs and active streaming turns have separate limits. Binary uploads share a 513 MiB budget per client; rejected requests are not encoded or queued, and queued payloads are removed when their requests settle. This budget covers retained encoded payloads, not temporary encoding allocations or application-owned media.

Attachment handlers may run concurrently. Outstanding deliveries with unfinished handlers are limited to 64 and 513 MiB per client. Exceeding either limit closes the connection with a limit error. Finish handlers promptly and release application-owned file data when no longer needed. Call listener unsubscribe functions when removing a view and `client.close()` when disposing its client. Reassembly, JSON/binary decoding, unread turn events, in-progress project files and unfinished file handlers share `ClientOptions.maxInboundBytes`, defaulting to 1026 MiB and configurable downward. Multiple clients in the same JavaScript realm also share a 2052 MiB ceiling. Normal handler completion releases credit before the receipt RPC replies. Abandoned backing buffers have a collection fallback; a retained subview continues to hold its charge. Browser tabs and workers have separate JavaScript realms. These working-storage estimates do not account for all application-owned memory.

## Per-message reasoning effort

`agent.ask` and `client.stream` accept optional `reasoningEffort`: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`. An updated NEXA gateway applies it to that turn without changing the saved agent configuration. Omit it to retain the agent's default. Providers map unsupported levels to their supported effort settings.

Both methods also accept `targetTimeSeconds`, an integer from 1 through 172800 (two days). The gateway gives the model a soft time target for planning, reasoning, verification, and refinement, shared across tool hops. The model can finish early or continue necessary work after the target. This field does not cancel the task or change transport timeouts. An explicit `reasoningEffort` takes precedence over the target's suggested effort; omitting the target preserves the existing behavior.

## Workflow capabilities

`supportsWorkflowDrafts`, `supportsWorkflowGraph`, `supportsWorkflowGroups`, `supportsWorkflowPlanning`, `supportsWorkflowPlanningSources`, and `supportsWorkflowRuns` check the connected gateway's advertised versions and required methods. They do not grant account access. Additive methods such as deletion, publications, schedules, model resolution, terminal controls, and usage must also appear in `client.hello.features.methods` before use. Call them with `client.call(Method.Workflows…, params)` and the generated `ParamsOf`/`ResultOf` types. See the [workflow guide](workflows.md) for examples and portable entry points.

For the complete package import map, see [entry points](exports.md).
