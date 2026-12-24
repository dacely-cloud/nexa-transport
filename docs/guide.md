# nexa-transport guide

`nexa-transport` connects browser and Node.js applications to the Nexa WebSocket gateway. It provides typed RPC, streaming events, attachment encoding, native payload decoding, and voice transport. Nexa runs the model, tools, skills, and background work on the server.

- [Connection and identity](#connection-and-identity)
- [New and past conversations](#new-and-past-conversations)
- [Streaming and running work](#streaming-and-running-work)
- [Images, GIFs, video, and documents](#images-gifs-video-and-documents)
- [Image and video generation](#image-and-video-generation)
- [Artifacts, files, and ZIP archives](#artifacts-files-and-zip-archives)
- [Audio and live voice](#audio-and-live-voice)
- [Tools, skills, and approvals](#tools-skills-and-approvals)
- [Events and synchronization](#events-and-synchronization)
- [Workflows](workflows.md)
- [Administration](#administration)
- [Errors and limits](#errors-and-limits)
- [Complete reference](#complete-reference)
- [Session recovery](sessions.md)
- [Runtime controls and integrations](operations.md)
- [Package entry points](exports.md)

## Connection and identity

Requires an ESM application, Node.js 22+ or a modern browser with `WebSocket`, `Blob`, `crypto`, `atob`, and `btoa`.

```ts
import { NexaClient } from 'nexa-transport';
import { Method } from 'nexa-protocol/gateway/Method.js';
import { EventName } from 'nexa-transport/events';
import { NexaMedia } from 'nexa-transport/media';

const client: NexaClient = await NexaClient.connect({
    url: 'wss://your-gateway.example',
    apiKey: 'YOUR_PERSONAL_API_KEY',
});

console.log(client.connected);
console.log(client.hello.auth.principalId);
console.log(client.hello.auth.scopes);
console.log(client.hello.features);
```

With a personal API key, omit `userId` from `client.call(Method.AgentAsk, ...)` and `client.stream(...)`. The gateway automatically uses the key’s user. `client.hello.auth.principalId` is the internal identity, for example `user:ralph`; `Ralph` is a display name for your UI. Sending `userId: 'Ralph'` fails because it does not match the authenticated principal. Do not derive identity from a display name. The SDK sends the credential through the WebSocket upgrade query so it works in browsers. Use WSS outside trusted local development; configure permitted frontend origins on the gateway, or use `--allow-origin '*'` to accept any origin while retaining authentication. The SDK does not store credentials. Do not put real keys in published frontend bundles or logged URLs.

A local Nexa operator can retrieve an automatically assigned key with `nexa api-keys get user:<id>`. New enabled users receive a default key; boot provisions one for enabled users without an active key when identity and per-user workspaces are enabled. `/apikey` commands provide personal key management on supported chat surfaces. Revocation is enforced by the server, including existing connections.

For device pairing:

```ts
const paired: NexaClient = await NexaClient.connect({
    url: 'wss://your-gateway.example',
    deviceId: 'stable-installation-id',
    deviceName: 'My application',
    pairingCode: 'CODE_FROM_OPERATOR',
});
const deviceToken: string | undefined = paired.hello.auth.token;
// Store an issued deviceToken in your application's credential store.
paired.close();

if (deviceToken !== undefined) {
    const reconnected: NexaClient = await NexaClient.connect({
        url: 'wss://your-gateway.example',
        deviceId: 'stable-installation-id',
        apiKey: deviceToken,
    });
    reconnected.close();
}
```

Pairing requires gateway support and an operator-issued code. Shared operator tokens and device credentials have different authority from personal keys. `hello.features.methods` describes the gateway catalog; it does not guarantee your key may call every listed method. Scope checks and per-user policy both apply. Personal keys can use permitted chat, voice, session subscriptions, task and workspace methods under their account. Administrative calls may require a device or operator credential; always use the negotiated catalog and server authorization rather than assuming authority from the credential type. Personal keys can use live voice when it is configured on the server.

Connection options also include `scopes`, `client: { id, version, platform }`, `signal`, `onListenerError`, and resource limits. `scopes` requests a subset of authority; it cannot grant additional privileges. See [client options](client.md).

## New and past conversations

Omit `conversationId` to start a new conversation:

```ts
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';

const first: ResultOf<typeof Method.AgentAsk> = await client.call(Method.AgentAsk, {
    message: 'Explain how this library works.',
});
const sessionKey: string = first.sessionKey;

const second: ResultOf<typeof Method.AgentAsk> = await client.call(Method.AgentAsk, {
    conversationId: sessionKey,
    message: 'Show a short example.',
});
console.log(second.text);
```

Save `sessionKey` in your application. Nexa's provider-level `conversationId` is a different identifier; gateway conversation requests use the session key. A result also contains `turnId`, `finishReason`, `reasoning`, `iterations`, and token `usage`.

```ts
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { Session } from 'nexa-protocol/session/SessionTypes.js';

const sessions: ResultOf<typeof Method.SessionsList> = await client.call(Method.SessionsList, {
    limit: 50,
});
const selected: Session | undefined = sessions[0];
if (selected !== undefined) {
    const details: ResultOf<typeof Method.SessionsGet> = await client.call(Method.SessionsGet, {
        id: selected.id,
    });
    const messages: ResultOf<typeof Method.SessionsMessages> = await client.call(
        Method.SessionsMessages,
        { id: selected.id },
    );
    // Render messages by role and content-block type, not as text-only records.
    await client.call(Method.AgentAsk, {
        conversationId: selected.id,
        message: 'Continue this conversation.',
    });
}
```

`SessionsMessages` can contain text, reasoning, tool calls/results, and media blocks. `SessionsList` exposes saved metadata such as title, timestamps, participants, usage, and optional recovery/open-turn state. An open flag describes saved state; use task queries/events to inspect current activity. `SessionsDelete({ id })` deletes the selected session and requires write authority. Queries and deletion are subject to user ownership rules.

After an established connection drops, the SDK tries again at most three seconds apart for about a minute, then up to 30 seconds apart, each wait shortened at random, and restores successful session subscriptions. With a `tokenProvider` it first asks the gateway, without signing in, whether it is back, and takes no token while the gateway says that it is away; without an answer it takes one at doubling intervals. Register `onReconnect` to refresh history and running tasks. In-flight calls and streams reject; mutations are never replayed. Set `reconnect: false` to disable this. `close()` permanently stops retries. After a full page reload, create a client and call `resumeSession` with your saved session key.

## Streaming and running work

Pass `modelReview: true` to `client.stream`, `agent.ask`, or `sessions.retry` to request an
additional AI completion audit. Pass `false` to use local completion checks only; omitting
it uses the server's `verification.modelReview` default. Local execution, evidence, and
delivery checks remain active in both modes. The AI audit adds inference latency and token
usage. Enabling it requires a gateway advertising `hello.features.modelReview: true`.
The preference belongs to that invocation, including saved retries, and does not change
other users or the saved agent configuration.

```ts
import type { NcapDelta } from 'nexa-protocol/ncap/DeltaTypes.js';
import type { AskResult } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { TurnStream } from 'nexa-transport/stream';

const turn: TurnStream = client.stream({
    conversationId: sessionKey,
    message: 'Inspect the project and explain the next steps.',
});

for await (const event of turn) {
    switch (event.type) {
        case 'text':
            console.log(event.text);
            break;
        case 'tool-start':
            console.log(event.call.name);
            break;
        case 'tool-progress':
            console.log(event.update);
            break;
        case 'tool-finish':
            console.log(event.outcome);
            break;
        case 'native': {
            const native: NcapDelta | null = NexaMedia.nativeEvent(event);
            if (native?.artifact !== undefined) console.log(native.artifact);
            break;
        }
    }
}
const result: AskResult = await turn.result;
```

The iterator includes turn/iteration lifecycle, status, reasoning, usage, tools, native events, and finish events. Use the discriminator and [WireTurnEvent variants](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/protocol.md#wireturnevent) to render all supported cases. `turn.streamId` identifies the local stream; `turn.result` resolves only with its terminal answer. Starting a stream returns immediately; a pending model turn is not itself a connection failure.

For a JSON final answer, pass `responseFormat: 'json'` in the turn parameters. Native tools remain available; intermediate reasoning and tool events still stream. Final text is withheld until the entire response parses as JSON and required completion checks pass. Invalid formatting receives bounded correction attempts. This requires `client.hello.features.jsonReplies === true`; older gateways are rejected before the turn starts. Check `incompleteReason` and validate your application schema separately.

For a work UI, show the last status/tool progress while waiting for text, keep the cancellation control available, and distinguish terminal completion, failure, and interruption. Native agent/backlog/graph events can describe delegated work independently of the visible answer.

```ts
import type { ResultOf, TaskRecord } from 'nexa-protocol/gateway/ProtocolTypes.js';

const tasks: ResultOf<typeof Method.TasksList> = await client.call(Method.TasksList, {});
const task: TaskRecord | undefined = tasks[0];
if (task !== undefined) {
    const current: ResultOf<typeof Method.TasksGet> = await client.call(Method.TasksGet, {
        id: task.runId,
    });
    console.log(current);
    // To explicitly cancel that task:
    // await client.call(Method.TasksCancel, { id: task.runId });
}
```

Task IDs, stream IDs, and session IDs are distinct. A task record is not guaranteed for every synchronous turn. To stop your own active stream, call `await turn.cancel()`, pass an `AbortSignal`, or break from the iterator. The stream API resolves the server run ID before requesting cancellation. Cancelling an ordinary `client.call()` only stops local waiting; it does not undo remote work. A disconnected client should inspect current task/session state before retrying a mutation.

## Images, GIFs, video, and documents

Check `client.hello.features.attachments` before relying on attachments. Supported inbound block types are `image`, `video`, `video-frame`, and `document`. Each accepts an inline source or a URL source. When `hello.features.binaryMedia` is true, the SDK sends inline image, video, frame, and document bytes in binary WebSocket frames. Existing base64-shaped protocol objects remain compatible; their payload strings are removed from the JSON header and transported as raw bytes. For large files, `client.uploadData` uses the account workspace data-upload methods and returns a server-chosen path; it does not accept an arbitrary destination path. The bytes go as raw HTTP `POST` requests to the gateway's `/v1/uploads`; each body starts with the file's name, size, destination and offset, followed by up to 16 MiB sliced from the Blob without base64 encoding or an extra copy. A larger file is sent as several requests in parallel. The connection's upload pass from `data.upload.pass` authorizes them; it travels in the body only and is replaced before it expires. A request is answered once its bytes are stored, and the one that completes the file answers with it. A request that failed in transit, was refused as retryable, or got a proxy timeout or server status without a gateway error (such as Cloudflare's 520-530) is sent again; it rewrites the same bytes, so the retry is safe. Send the returned path as a short text attachment; use native file or media tools to inspect the original bytes instead of copying large files into the turn payload.

Browser `File` objects are `Blob` objects and work directly:

```ts
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { InboundAttachment } from 'nexa-protocol/gateway/AttachmentTypes.js';

const image: InboundAttachment = await NexaMedia.image(
    new Blob([imageBytes], { type: 'image/png' }),
    'Front view',
);
const pdf: InboundAttachment = await NexaMedia.document(
    new Blob([pdfBytes], { type: 'application/pdf' }),
    'Report',
);
const reply: ResultOf<typeof Method.AgentAsk> = await client.call(Method.AgentAsk, {
    message: 'Compare the diagram with this report.',
    attachments: [image, pdf],
});
```

Here `imageBytes` and `pdfBytes` are `Uint8Array<ArrayBuffer>` values from your file picker or application. In Node.js, read the file using `node:fs/promises` and put the resulting bytes in a `Blob` with its actual MIME type. The library itself has no filesystem dependency.

A URL source delegates retrieval to Nexa:

```ts
await client.call(Method.AgentAsk, {
    message: 'Describe the image.',
    attachments: [
        {
            type: 'image',
            source: { kind: 'url', url: 'https://example.com/image.png' },
        },
    ],
});
```

An attachment title is a display label, not a media ID. Server media tools require the actual returned `media_` identifier followed by 64 hexadecimal characters. A filename such as `report.pdf` cannot be passed as `mediaId`. Send the document bytes or URL in `attachments`; a filename in the message alone does not upload a document.

The URL must be accessible to the server. Browser cookies and application authorization headers are not forwarded by this source shape. Server URL-access policy and provider format support still apply.

| Content              | Encoding                                                | What the SDK guarantees                                                                       |
| -------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| PNG/JPEG/WebP        | `NexaMedia.image(blob)`                                 | Encodes bytes and preserves MIME type; model decoding is server-dependent                     |
| GIF                  | `NexaMedia.image(gifBlob)` with `image/gif`             | Transports original GIF bytes; does not decode animation or guarantee every frame is analyzed |
| Video file           | `NexaMedia.video(blob)` with its actual video MIME type | Transports the container; does not transcode or sample frames                                 |
| Ordered video frames | `NexaMedia.videoFrame(blob)` per frame                  | Preserves attachment order; consecutive frame blocks represent a clip                         |
| PDF/document         | `NexaMedia.document(blob)`                              | Transports a document source; extraction and supported formats depend on Nexa/provider        |

```ts
import type { InboundAttachment } from 'nexa-protocol/gateway/AttachmentTypes.js';

const clip: InboundAttachment = await NexaMedia.video(videoFile, 'Clip');
const frames: InboundAttachment[] = await Promise.all(
    frameFiles.map((file: Blob): Promise<InboundAttachment> => NexaMedia.videoFrame(file)),
);
await client.call(Method.AgentAsk, {
    message: 'Compare the original clip with these ordered frames.',
    attachments: [clip, ...frames],
});
```

`videoFile` is a browser `File`; `frameFiles` is a `readonly File[]` supplied by your application.

The SDK does not expose frame timestamps or an FPS option in `videoFrame`. Supply temporal context in the message if necessary. A GIF requiring motion analysis can be decoded by your application into ordered frames or converted into a supported video before attachment.

## Image and video generation

Generation is an agent task. There is no `generateImage()` or `generateVideo()` SDK endpoint. Ask Nexa through `AgentAsk` or `stream`; the configured server tools/providers perform generation and delivery. For multiple distinct images, request separate files with one scene per image. Nexa provides `generate_images`, a batch tool with 1–8 independently prompted entries, one generated file per entry, progress updates, and per-item outcomes. Entries are submitted concurrently so Nerva can combine compatible requests into native GPU batches; the engine may split them according to dimensions, sampling settings, and available memory. Successful files survive a partial batch failure. Only the first output may have an inline model preview; all successful files remain available for delivery through `onAttachment` and later session downloads.

```ts
import type { NcapDelta } from 'nexa-protocol/ncap/DeltaTypes.js';
import type { AskResult } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { TurnStream } from 'nexa-transport/stream';

const generation: TurnStream = client.stream({
    message: 'Generate a PNG illustration of a small observatory at night and return the artifact.',
});
for await (const event of generation) {
    if (event.type === 'tool-finish') console.log(event.outcome);
    const native: NcapDelta | null = NexaMedia.nativeEvent(event);
    if (native?.artifact !== undefined) console.log(native.artifact);
    if (native?.video !== undefined) console.log(native.video);
}
const generated: AskResult = await generation.result;
```

For video, request the duration, format, and visual content in the message. For image editing or image-to-video, include an image attachment. For GIF output, request a GIF and use the returned artifact/file if the server can produce it. Prompting does not guarantee an installed generator, a particular model, a codec, or a downloadable URL. Report tool errors and the terminal response in your application.

Native video events have a `phase` discriminator. Inspect the [NcapDelta video field](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/protocol.md#ncapdelta) for begin/chunk/end payloads and format metadata. `NexaMedia.nativeEvent()` restores chunk byte arrays. Assemble chunks according to the announced format; the SDK does not mux containers or provide a video player.

## Artifacts, files, and ZIP archives

The gateway registers the same `send_media` tool used by chat channels. Pass an `onAttachment` handler to `NexaClient.connect`: each hello declares whether this client receives the files the agent sends, from whether a handler is registered at that moment, and a client that declares none gets each file's workspace path instead of the file. A handler added with `client.onAttachment()` after connecting counts from the next reconnect, and `client.acceptsAttachments` overrides the declaration. Requested downloads reach every registered handler. The callback supplies raw `Uint8Array` bytes for images, audio, video, documents, and archives:

```ts
import type { ReceivedAttachment } from 'nexa-transport';
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';

const stopFiles: () => void = client.onAttachment((file: ReceivedAttachment): void => {
    const blob: Blob = new Blob([file.data], { type: file.mimeType });
    console.log(file.id, file.filename, blob);
});
const delivery: ResultOf<typeof Method.AgentAsk> = await client.call(Method.AgentAsk, {
    message: 'Create a report and send the PDF.',
});
console.log(delivery.attachments);
stopFiles();
```

`attachments` in the final result and `attachment` stream events contain metadata, not another copy of the bytes. Match their `id` with the callback's `id`; `streamId` identifies streaming deliveries. The SDK does not retain delivered bytes after notifying listeners. Files can be up to **300 MiB each**. Transfers use **256 KiB binary chunks**, with backpressure, ordering checks, and cleanup after disconnect or 30 seconds without progress. The SDK reassembles a file before calling `onAttachment`. At most 64 files can be delivered per turn. Uploads may contain multiple attachments with at most 300 MiB of combined bytes per request; larger batches should use separate requests. Delivery receipts require a successful client attachment handler. Register `onAttachment` before requesting files. Handlers may return a promise; resolve it after adding the file to your UI or saving it, and throw or reject on failure. The SDK sends `Method.MediaAcknowledge` automatically. Missing handlers, rejected handlers, and a 15-second acknowledgment timeout produce a tool error visible to the model. When a client disconnects, the gateway continues the accepted turn and saves its files to the owned session for later download; offline storage does not claim live receipt. Receipt does not prove a human viewed the file. Clients using older library versions must update to send acknowledgments.

Keep delivered file and video bytes outside the chat transcript. For a browser preview or download,
create a Blob from `file.data` with `file.mimeType`, then use `URL.createObjectURL(blob)`. Retain that
short URL with the owning conversation and revoke it when the last owner releases the file. A
300 MiB file becomes about 400 MiB when base64-encoded; placing that string in a chat transcript
can hit a text display limit even though the binary transfer succeeded. JSON frame and chat text
limits are separate from the 300 MiB file limit, including for unchunked binary deliveries.

Other deliverables may appear as native artifact events, tool-result content, document/media blocks, or links in the final answer. Preserve all of these channels when building an artifact viewer. `NcapArtifactDelta` contains `item`, `title`, and an `artifact` string; that string is not guaranteed to be a URL or file bytes.

```ts
import type { NcapDelta, NcapArtifactDelta } from 'nexa-protocol/ncap/DeltaTypes.js';

const native: NcapDelta | null = NexaMedia.nativeEvent(event);
if (native?.artifact !== undefined) {
    const { item, title, artifact }: NcapArtifactDelta = native.artifact;
    // Store this metadata in your application's artifact list.
}
```

For delivered binary payloads, `NexaMedia.bytes(value)` decodes a JSON array or serialized `Uint8Array` record. `fromBase64(value)` decodes a base64 field. Neither helper fetches a file. Only treat a field as bytes when its protocol type says it is binary; artifact strings can contain references or text.

If Nexa supplies an HTTP(S) download URL, download it using your application's HTTP client and the documented authorization for that endpoint. A local server filesystem path is not a browser download URL. This SDK has no universal artifact download, filesystem read, archive extraction, or signed-URL API.

For ZIP creation, ask the agent to archive the requested deliverables and return the archive. Its toolchain must support that operation. ZIP inputs are not a dedicated gateway attachment type: do not assume `document(application/zip)` will extract an archive. Provide an accessible archive URL in your request or arrange an authorized workspace upload through your application, then ask Nexa to inspect it. Whether it can fetch, extract, or serve the archive is a server capability.

For large generated files, prefer server-provided download references over unbounded inline payloads. Render untrusted artifact text as text unless your application intentionally sanitizes and supports its markup.

## Audio and live voice

The voice RPCs transport raw **mono PCM16** in binary WebSocket frames when binary media is supported. Use `sendAudio()` and `onAudio()` for typed byte arrays. The lower-level `Method.VoiceAudio` and `EventName.VoiceAudio` interfaces retain their base64 field shape for compatibility; the SDK packs and restores those fields at the wire boundary. They do not accept MP3, WAV containers, Opus, or microphone `MediaRecorder` blobs directly. Capture/decode, resampling, frame buffering, and playback belong to the application.

Register listeners before opening a call:

```ts
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { VoiceEvent } from 'nexa-transport/events';
import type { ReceivedAudio } from 'nexa-transport';

const stopAudio: () => void = client.onAudio((frame: ReceivedAudio): void => {
    const pcm: Uint8Array<ArrayBuffer> = frame.data;
    // Queue PCM16 for playback at frame.sampleRate; route by frame.callId.
});
const stopVoiceEvents: () => void = client.on(EventName.VoiceEvent, (event: VoiceEvent): void => {
    console.log(event.callId, event);
});
const voice: ResultOf<typeof Method.VoiceStart> = await client.call(Method.VoiceStart, {
    conversationId: sessionKey,
});

try {
    // microphonePcm is one mono PCM16 frame at voice.sampleRate.
    // Buffer/split your capture stream into voice.frameBytes-byte frames.
    await client.sendAudio(voice.callId, microphonePcm);
} finally {
    await client.call(Method.VoiceStop, { callId: voice.callId });
    stopAudio();
    stopVoiceEvents();
}
```

Here `microphonePcm` is a `Uint8Array<ArrayBuffer>` produced by your audio capture code. Use the returned `sampleRate` and `frameBytes`; do not hardcode either. Keep capture backpressure bounded and release microphone tracks/audio resources on stop or disconnect. Voice-event variants include transcripts and call state; their exact fields are in [VoiceCallEvent](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/protocol.md#voicecallevent).

Native NCAP `voice` output is a separate binary event field, decoded by `nativeEvent()`. Do not assume those bytes have the same framing as `voice.audio`; use the producing provider's format contract.

For recorded messages with playback and a final transcript, use [saved chat voice notes](streaming-voice.md#saved-chat-voice-notes). Speech synthesis and music generation require a server tool or workflow. Live voice additionally requires server voice configuration and an authorized credential, including a personal API key.

## Tools, skills, and approvals

The transport does not execute tools on the client or send a local tool catalog. Nexa chooses and executes tools under the authenticated user's permissions. Work mode receives the server's tools, skills, and execution context; conversational replies can omit them. `tool-start`, `tool-progress`, and `tool-finish` expose execution to your UI. A server skill is not an SDK plugin; there is no standalone skill-installation RPC in this contract.

The gateway publishes presentation data for tool events. Use the call ID to associate progress with its start and outcome, and render the public label, failure message, and any typed receipt. Search results carry ranked links in query-matched `result.display` and a short count in `result.content`. The gateway unwraps Google and DuckDuckGo redirects that encode a public HTTP(S) destination and removes credential parameters before publishing the link. This includes paired OAuth response code and state parameters on application-defined return paths. When engines return the same public destination, the receipt keeps its first ranked result. The `engine` field can be `google`, `duckduckgo`, or `web` for other search backends. Successful browser page reads can include a receipt with a URL and title. File reads expose activity, including the paths when available, while the file bodies stay in the agent's context. Browser transcripts, discovery results, skill instructions, and private execution receipts stay on the server. Shell output is available in `commandExecution.terminalOutput` when present. Attachments use the authenticated binary media channel.

Apply shell progress in stream order and track output by stream and call ID. Updates from parallel calls can alternate. Replace the output with `update.outputSnapshot` whenever present, including an empty string. Otherwise, append `update.text` when present. Both the originating stream and a session subscription can send only the newly appended text after delivering its preceding snapshot. A late subscriber or a subscriber that missed the preceding update receives a complete replacement snapshot. A completion can omit `commandExecution.terminalOutput` when that recipient already received the matching output. When that field is absent, keep the displayed output and still apply the completion status and exit code. Saved history retains a bounded final snapshot when the command provides one and can consolidate consecutive replacement snapshots to the latest complete output for that tool.

Failed shell calls carry a public error message and can retain terminal output that already arrived in progress events. A failed completion can carry a minimal `cleanupUnconfirmed` receipt with the existing process ID for retrying Stop. This applies to live events, compact history, and binary reconnects.

### Inline SVG diagrams

Nexa draws diagrams as a fenced `svg` code block inside the reply text, so they arrive through ordinary `text` events and saved assistant messages rather than a tool result. Web chat renders the block as a sanitized native figure in its theme; other clients can show it as code. Gateways no longer emit `ToolResult.visual`, and saved `visual` blocks from older sessions are not forwarded. See [Inline SVG diagrams](visual-responses.md) for the theme vocabulary, the safety rules and an example.

### Inline charts

Nexa writes charts the same way, as a fenced `chart` code block in the reply text: `key: value` settings, a `---` line and CSV rows. They arrive through `text` events, so a client that renders them can draw each row as it streams in. Gateways no longer emit `graphic` events or `ToolResult.graphic` for new replies; older saved history can still contain `graphic` events, which a client may ignore. See [Inline charts](graphics.md) for the format, every chart type and its settings.

Approval notifications and saved history carry the request ID, tool, summary, risk, and timing. The operator reads pending operation details with `ApprovalsList` before making a decision. Older gateways may include `detail` in notifications.

```ts
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { ApprovalRequestedData } from 'nexa-protocol/gateway/ProtocolEventTypes.js';

const unsubscribe: () => void = client.on(
    EventName.ApprovalRequested,
    (request: ApprovalRequestedData): void => {
        console.log(request.approvalId, request.summary);
    },
);
const pending: ResultOf<typeof Method.ApprovalsList> = await client.call(Method.ApprovalsList, {});
// Present the matching pending operation before an authorized operator decides.
await client.call(Method.ApprovalsResolve, {
    approvalId: 'SELECTED_APPROVAL_ID',
    approved: true,
    reason: 'Approved by the operator',
});
unsubscribe();
```

Approval listing/resolution requires operator-level access in the current gateway. A personal API key cannot approve arbitrary tool actions. Handle refusal or pending approval as normal application states.

## Events and synchronization

`client.on(EventName.Name, listener)` gives a validated, typed payload. `client.onEvent(listener)` gives the raw validated envelope (`event`, lossless JSON `data`, and bigint `seq`) including unknown future event names. All listener registration methods return an unsubscribe function.

| Event                                   | Use                                               |
| --------------------------------------- | ------------------------------------------------- |
| `Challenge`                             | Connection challenge, normally handled internally |
| `TurnEvent`                             | A run's streaming event envelope                  |
| `TurnEnd`                               | Terminal result or failure for a run              |
| `SessionMessage`                        | Messages on an authorized session subscription    |
| `ApprovalRequested`, `ApprovalResolved` | Approval UI synchronization                       |
| `JobsChanged`, `AgentsChanged`          | Refresh the corresponding lists                   |
| `VoiceAudio`, `VoiceEvent`              | Audio frames, transcripts, and call state         |
| `Shutdown`                              | Server shutdown notification                      |

```ts
import type { SessionMessageData } from 'nexa-protocol/gateway/ProtocolEventTypes.js';

const stopMessages: () => void = client.on(
    EventName.SessionMessage,
    (message: SessionMessageData): void => {
        console.log(message.sessionId, message.role, message.text);
    },
);
await client.call(Method.SessionsSubscribe, { sessionId: sessionKey });
// Later:
await client.call(Method.SessionsUnsubscribe, { sessionId: sessionKey });
stopMessages();
```

Subscriptions require gateway authorization and session ownership. Personal account credentials can subscribe to their own sessions. Locally started streams already deliver their events; avoid displaying duplicates when combining stream and subscription feeds.

Use `client.onSequenceGap(({ expected, received }) => ...)` to detect missing events and refresh affected state. The library does not replay gaps. An event that announces saved state but that this version cannot read is reported as a gap too, and the connection stays open. Use `onClose()` to report interruptions and release live audio resources, and `onReconnect()` to refresh session state. Event and attachment listeners remain registered across automatic reconnects. Use `onListenerError` in connection options to report exceptions thrown by application listeners.

Native events carry NCAP presentation fields for content and reasoning, status, usage, media, artifacts, agents, backlog, workspace indexing, findings, and research. Workspace indexing reports use `graph.phase` with `begin` or `end`. Symbols, relations, source spans, and grounding references stay in the runtime. `NexaMedia.nativeEvent` also normalizes older gateway graph packets to indexing status. Supervision notices carry the round number and a short summary. Native agent tool notices carry the tool name and attribution. Native finding cards carry the claim, location, severity, and reporting agents. Backlog cards carry task identity and status. The gateway sends an empty `finding.evidence` string and `backlog.acceptance` array in live packets and saved history. Executable block fragments, engine conversation identifiers, expert selection, preflight and reflection traces, skill diagnostics, and supervision directives stay in the runtime. Ordinary code in the answer streams as standard text. Use the tool lifecycle events for public inputs, status, errors, and supported output such as terminal logs, source links, and matching filenames. Most successful tool calls have an empty `result.content`. Model-facing tool responses remain on the gateway. See [NcapDelta](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/protocol.md#ncapdelta) for the engine field types.

## Administration

All method families are documented individually in the [RPC reference](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/methods.md):

| Family           | Operations                                                            |
| ---------------- | --------------------------------------------------------------------- |
| Agent            | Ask, stream, steer, list and define agents                            |
| Sessions         | History, files, pins, rename, input/retry, subscriptions and deletion |
| Tasks            | List, get, cancel                                                     |
| Workspaces       | List, describe, create, destroy                                       |
| Approvals        | List and resolve                                                      |
| Jobs             | List, add and remove scheduled jobs                                   |
| Credit           | Summary, budgets, wallet and transaction history                      |
| Channels         | List, status, dead letters                                            |
| Devices          | List, approve, reject and revoke pairing                              |
| Accounts         | List, create, remove and usage                                        |
| Teams            | List, create, set member and remove                                   |
| Shares           | List, create and remove                                               |
| Config           | Get, set and unset                                                    |
| Logs and health  | Log tail and health check                                             |
| Data uploads     | Pass, target, select, cancel; bytes go over HTTP (use uploadData)     |
| Processes        | List, log, input, resize, stop                                        |
| Reverse          | Saved investigations and evidence pages                               |
| Roblox           | Credentials and owned telemetry                                       |
| Workflows        | Editing, planning, execution, models, publication and schedules       |
| Office and media | Owner proof and delivery acknowledgment                               |
| Voice            | Start, audio and stop                                                 |

The server's `hello.features.methodScopes` gives the baseline scope for each method. Per-user authorization can be narrower. Administrative methods are not an alternative way around user isolation.

## Errors and limits

```ts
import { TransportError } from 'nexa-transport/errors';

try {
    await client.call(Method.Health, {}, { timeoutMs: 10_000 });
} catch (error: unknown) {
    if (error instanceof TransportError) {
        console.error(error.code, error.remote?.code, error.message);
    } else {
        throw error;
    }
}
```

Transport error categories are `closed`, `timeout`, `aborted`, `protocol`, `limit`, `connection`, and `remote`. Remote errors preserve the server's code, details, and retry metadata. Bad local arguments can also throw `TypeError` or `RangeError`. RPC parameters, responses, and known events are runtime-validated. Unsupported or incompatible payloads fail explicitly.

| Limit                       | Default                |
| --------------------------- | ---------------------- |
| Connection deadline         | 15 seconds             |
| RPC deadline                | 60 seconds             |
| Pending requests            | 64                     |
| WebSocket JSON message size | 16 MiB                 |
| Stream duration             | 1 hour                 |
| Unread stream events        | 256                    |
| Unread stream JSON bytes    | 8 MiB                  |
| Inline Blob helper size     | 1 byte through 300 MiB |
| Decoded binary JSON         | At most 16 MiB         |

On gateways advertising `binaryMedia`, upload payloads travel as raw chunks, so a 300 MiB file does not require a 300 MiB WebSocket message. JSON metadata and each wire frame remain bounded. Older gateways use the base64 JSON representation and its smaller frame limits. Server limits in `hello` may be stricter. Raise a per-call `timeoutMs` for a long `AgentAsk`, or use streaming and consume events promptly. A stream exceeding its buffer limits is cancelled. `close()` is idempotent, closes the socket, and rejects pending operations.

RPC mutations are never automatically retried. Connection retries and read-subscription restoration are separate. Retrying a timed-out mutating call can duplicate work. Reconcile the session/task state first. The SDK does not persist credentials, retry mutations, play media, transcode codecs, or render artifacts for you.

## Complete reference

- [Runtime controls, jobs, wallets, and Roblox](operations.md)

- [Package entry points](exports.md)
- [Session recovery and saved attachments](sessions.md)
- [Workflows](workflows.md)

- [Client, stream, media helpers, and options](client.md)
- [Every RPC method with parameters, results, and a call template](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/methods.md)
- [All protocol type fields and variants](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/protocol.md)
- [Typed source examples](../examples)

The method/type pages are generated from the gateway contract together with the protocol types. `npm run docs:check` compiles `ts` and `typescript` code blocks across README and every documentation page against the SDK and checks variable annotations. Snippets share the connection setup above; file and microphone inputs are supplied by the application. Stream loop bindings are inferred from the explicitly typed `TurnStream` because TypeScript forbids type annotations on `for...of` bindings.

## Recover after a reload or disconnect

Keep the session key in your application's storage, scoped to the authenticated user. Supply a stable `conversationId` when starting a turn so the conversation can be found even if the connection drops before acceptance. Accepted streaming work continues after the page closes, while Nexa stays running. Use explicit cancellation to stop it. A server shutdown still cancels running turns; this is not restart recovery.

```typescript
import { NexaClient, type SessionSnapshot } from 'nexa-transport';
import { Method } from 'nexa-protocol/gateway/Method.js';

const client: NexaClient = await NexaClient.connect({
    url: 'wss://nexa.example.com',
    apiKey: 'YOUR_API_KEY',
});
const sessionKey: string = 'user:ralph::saved-conversation';
const session: SessionSnapshot = await client.resumeSession(sessionKey);
console.log(session.messages, session.tasks, session.files);
client.onReconnect((): void => {
    void refresh();
});
async function refresh(): Promise<void> {
    try {
        const snapshot: SessionSnapshot = await client.resumeSession(sessionKey);
        console.log(snapshot);
    } catch (error: unknown) {
        console.error(error);
    }
}
client.onAttachment((file): void => {
    console.log(file.filename, file.data);
});
// Render session.files as attachment cards using metadata only.
// Call this function from the attachment's Download/Open button.
async function downloadSavedFile(attachmentId: string): Promise<void> {
    await client.call(Method.SessionsDownload, {
        id: sessionKey,
        attachmentId,
    });
}
```

`resumeSession()` and `Method.SessionsFiles` return saved-file metadata only; they do not download attachment contents or call `onAttachment`. Render filenames, MIME types and sizes from `session.files`. Keep ZIPs, PDFs and other documents metadata-only until the user clicks Download/Open, then call `downloadSavedFile(file.id)`. Do not loop over all saved files and download them on resume. Your UI may explicitly request image/video previews, preferably only for visible items; automatic preview downloads are not performed by the SDK.

Downloads use the same raw, chunked binary transport and `onAttachment` callback as live files. Session ownership is checked for both listing and downloading. The gateway saves files before attempting live delivery. Deleting a session removes its saved files. Reconnect restores subscriptions but does not replay missed events; refresh saved history and tasks to reconcile your UI. A snapshot may overlap live events, so reconcile by session/task identity instead of appending the same state twice.

Gateways advertising `hello.features.sessionHistory` preserve the complete presentation transcript independently of model-context compaction. `resumeSession()` includes `history` on these gateways. `client.readHistory(sessionKey)` reads a fixed snapshot through bounded pages, validates each record, and preserves native worker events, reasoning, tools, approvals, site cards, inputs, attachment identities, terminal outcomes, and their original times. Replace the restored conversation by its session identity; do not append another copy on each read. Records have stable IDs for reconciliation.

```ts
import type { SessionHistoryRecord } from 'nexa-protocol/gateway/HistoryTypes.js';

if (client.supportsSessionHistory) {
    const records: readonly SessionHistoryRecord[] = await client.readHistory(sessionKey);
    console.log(records);
}
```

`client.downloadSessionFile(sessionKey, attachmentId)` returns the original bytes through authenticated binary delivery and matches both session and attachment IDs. Restore image, video, document, and 3D previews through the same renderer used for live delivery. The SDK never repeats a user input to resume a view. Older sessions import recoverable canonical entries and archived transcripts; events and bytes already discarded by an older server cannot be reconstructed. A torn final journal write preserves its incomplete bytes on the server and adds an explicit recovery notice. Complete invalid records cause a read error rather than a silently shortened view.

## Individual worker status

Nexa streams `agents-status` updates for its delegated workers, independently of parent text and tool completion. Use each worker's `id` as the UI key; multiple workers can share an `agentId` (persona). `parentId` and `rootId` describe the delegation tree. Updates include `goal`, `depth`, `state`, `activity`, `startedAt`, and `lastActivityAt`. Times are decimal epoch-millisecond strings.

```ts
import { WorkerState, type WorkerStatus } from 'nexa-protocol/agent/WorkerStatusTypes.js';
import type { AskResult } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { TurnStream } from 'nexa-transport/stream';

const workers: Map<string, WorkerStatus> = new Map<string, WorkerStatus>();
const turn: TurnStream = client.stream({
    message: 'Delegate independent research and review tasks, then combine the findings.',
    conversationId: 'YOUR_SESSION_KEY',
});
for await (const event of turn) {
    if (event.type !== 'agents-status') continue;
    for (const worker of event.workers) {
        workers.set(worker.id, worker);
        console.log(worker.id, worker.goal, worker.state, worker.activity);
        if (worker.state === WorkerState.Failed) console.error('Worker failed:', worker.id);
    }
}
const result: AskResult = await turn.result;
console.log(result.text);
```

States are `WorkerState.Queued`, `Working`, `Stopping`, `Done`, `Failed`, `Aborted`, and `Refused`. Upsert updates rather than replacing the whole UI list: completed workers can disappear from later snapshots after their reports are collected. Fast updates may be coalesced to the latest status per worker. A quiet worker is not automatically marked failed.

This requires an engine version that emits `agents-status`. Gateways advertising `sessionHistory` retain these updates and nested worker events in the durable presentation transcript. Existing session subscriptions receive these turn events too; workers still tracked by the engine are included when a new turn starts. For provider-native NCAP agents, continue using `NexaMedia.nativeEvent(event)?.agent`, keyed by its `item`; those are a separate provider-managed lifecycle.

### Keeping another window attached

When `client.supportsSessionHistoryUpdates` is true, register `EventName.SessionHistory`, `onReconnect`, and `onSequenceGap` listeners before calling `Method.SessionsSubscribe`. Read the initial journal after subscribing. A `session.history` event announces a durable byte range for its `sessionId`; it does not contain a copy of the presentation payload. Serialize catch-up reads using the previous complete cursor, apply each record ID once, and ignore other session IDs. If a notification arrives during a read, read again after that read finishes. Reconnect and sequence gaps also require catch-up. Unsubscribe and remove listeners when the view closes.

```ts
import type { SavedHistorySnapshot } from 'nexa-transport';
const saved: SavedHistorySnapshot = await client.readHistorySnapshot(sessionKey);
const later: SavedHistorySnapshot = await client.readHistorySnapshot(sessionKey, saved.endCursor);
console.log(later.records, later.endCursor);
```

Task snapshots expose the canonical saved session ID. Use a task's `runId` with `Method.AgentSteer` or `Method.TasksCancel` to control an owned run from a reopened window; `streamId` identifies presentation events. Refresh tasks after catching up and discard tasks whose journal already contains their terminal record.

Call `turn.detach()` when leaving a local stream view while accepted work should continue. It rejects that local iterator/result and releases its listeners without sending cancellation. Keep attachment receipt attached to the authenticated client while it remains connected, including for detached turns, so live file acknowledgements still succeed. Explicit Stop uses `turn.cancel()`; abort signals and breaking an unfinished iterator continue to cancel. A full page close leaves the gateway's saved file destination available to other views.

Native design rotations use a revision-checked `design.save` operation:
`{op:"rotate",pageId:"page-1",selection:["a","b"],angle:45}`. The angle is a world-space delta between -360 and 360 degrees. Omitting both pivotX and pivotY uses the combined rotated bounds center; specifying both chooses a world pivot. The command rotates selected roots once, preserving child records, visible sizes and constraints through rotated automatic ancestors. A single flowing child may rotate in place; movement about a shared pivot requires absolute placement. `design_guide` with operation `rotate` exposes the exact bounded save schema. The operation is included in portable edits and generated wire validation.

## Cached VM resource monitoring

Read `Method.EnvironmentUsage` with `{}` on the existing authenticated connection. It reports only the current account and never starts, provisions or resumes a VM. Require the current hello to advertise `environment.usage` with method scope `read`, plus authenticated read authority (including the server's write/admin implications), before calling. Recheck discovery after reconnect because another Nexa replica can expose different capabilities.

`Method.EnvironmentAdminUsage` accepts an explicit account `userId`. It requires the separately advertised `admin` method scope and authenticated administrator authority; deployment policy and fresh server-side authorization still apply. Statistics availability does not enable lifecycle controls, and lifecycle controls do not imply statistics availability.

Both calls return `VmUsageSnapshot`. An absent environment or a null metric means there is no measurement to display. Preserve decimal strings for generations, timestamps, bytes and cumulative CPU nanoseconds; convert only after validating the destination range. Each metric retains its own observation time and freshness. Hypervisor CPU/host resident memory and informational guest RAM/filesystem measurements have different sources. Receiving a cached reply does not make an old measurement fresh.

`Method.EnvironmentAdminNetwork` accepts `{ cursor: null }` for the first page and an opaque continuation for subsequent pages. Require its current advertised `admin` scope and authenticated administrator authority. Its `VmUsageNetworkSnapshot` contains full configured-network totals independently of its at most 25 account rows. Providers sharing one protected API origin and tenant are counted once; independent account namespaces remain distinct. Preserve the returned provider identifiers, per-metric observation times and decimal-string totals. The cursor selects a page inside protected server configuration and never grants authority or selects a tenant, provider endpoint or user target. Monitoring does not provision or contact a guest.
