<div align="center">

# nexa-transport

### Nexa in your application.

Typed WebSocket client for browsers and Node.js.

Chat, tools, media, artifacts, and voice through the Nexa gateway.

[![types](https://img.shields.io/badge/types-included-2563ff.svg?labelColor=0e1520)](#api)
[![node](https://img.shields.io/badge/Node.js-22%2B-22e3ab.svg?labelColor=0e1520)](#installation)
[![protocol](https://img.shields.io/badge/protocol-Nexa_v1-7c3aed.svg?labelColor=0e1520)](#gateway-compatibility)
[![license](https://img.shields.io/badge/license-Apache--2.0-8b9ab4.svg?labelColor=0e1520)](./LICENSE)

</div>

---

<details>
<summary><b>Contents</b></summary>

- [Installation](#installation)
- [Quick start](#quick-start)
- [Conversations](#conversations)
- [Streaming](#streaming)
- [Media and artifacts](#media-and-artifacts)
- [Events and approvals](#events-and-approvals)
- [Authentication](#authentication)
- [API](#api)
- [Configuration](#configuration)
- [Gateway compatibility](#gateway-compatibility)
- [Development](#development)

</details>

## Documentation

- [Complete usage guide](./docs/guide.md): conversations, running work, tools, skills, audio, images, GIFs, video, generation, documents, artifacts, and ZIP workflows.
- [Memory testing and ownership](./docs/memory.md): cleanup guarantees, regression tests, and browser stress tests.
- [Inline charts](./docs/graphics.md): the fenced chart block format, chart types, settings and live rendering.
- [Client API](./docs/client.md): client methods, helpers, options, events, and errors.
- [Package entry points](./docs/exports.md): every public runtime/type import and its contract.
- [Session recovery](./docs/sessions.md): stream acceptance, cancellation/detachment, durable history, and lazy saved-file downloads.
- [Runtime controls and integrations](./docs/operations.md): processes, scheduled jobs, wallets, Roblox, and administration.
- [RPC reference](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/methods.md): every bundled method with call templates, parameters, and results.
- [Binary media protocol](./docs/binary-media.md): raw bytes, chunking, limits, and file delivery.
- [Protocol types](https://github.com/dacely-cloud/nexa-protocol/blob/main/docs/protocol.md): every payload field and union variant.
- [Workflows](./docs/workflows.md): capability checks, drafts, deletion, runs, models, templates, HTTP requests, terminal agents, and usage.
- [Workflow resources](./docs/workflow-resources.md) and [schedules](./docs/workflow-schedules.md): bindings, groups, immutable publications, and timed execution.
- [VM connections](./docs/vm-connections.md): licensed tools installed on the user's VM, subscription sign-in, and connected chat models.
- [Attached environments](./docs/attached-environments.md): lend your own machine, container or sandbox to a turn and answer its commands and file operations.
- [Saved browser evidence](./docs/reverse-browser-webmcp.md): passive WebMCP declarations and links to source, module, storage, structure, and screenshot reads.
- [Steering](./docs/steering.md) and [streaming voice](./docs/streaming-voice.md): active-turn corrections and microphone transcripts.

## Features

|                    |                                                                     |
| ------------------ | ------------------------------------------------------------------- |
| **Typed RPC**      | Method enums with method-specific parameters and results.           |
| **Conversations**  | Create, resume, list, and retrieve chat history.                    |
| **Streaming**      | Text, reasoning, tool progress, and terminal results.               |
| **Media**          | Images, videos, ordered frames, and documents.                      |
| **Rich output**    | Tool results, artifacts, NCAP events, and binary payloads.          |
| **Voice**          | PCM audio transport, transcripts, and call lifecycle.               |
| **Access control** | API keys, device pairing, scopes, and tool approvals.               |
| **Portable**       | Browser and Node.js support; one runtime dependency, nexa-protocol. |

## Installation

Requires Node.js 22+ or a modern browser. Distributed as ESM with TypeScript declarations.

Install it from GitHub at a commit, together with the `nexa-protocol` commit that
`package.json` here pins. Wire definitions such as graphics, account connections
and terminal application names are imported from `nexa-protocol` directly, so your
application declares both:

```json
"nexa-transport": "git+https://github.com/dacely-cloud/nexa-transport.git#<commit>",
"nexa-protocol": "https://codeload.github.com/dacely-cloud/nexa-protocol/tar.gz/<commit>"
```

npm builds the package on install (`prepare`). `nexa-protocol` is public and installs
from its commit tarball. Projects that restrict remote dependencies with
`allow-remote=root` must declare `nexa-protocol` themselves, because npm refuses a URL
dependency reached only through another package. The package is ESM: use ES imports and `import type` for [type-only entry points](./docs/exports.md).

## Quick start

```ts
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';

import { NexaClient } from 'nexa-transport';
import { Method } from 'nexa-protocol/gateway/Method.js';

const client: NexaClient = await NexaClient.connect({
    url: 'wss://nexa.example.com',
    apiKey: 'YOUR_API_KEY',
});

try {
    const answer: ResultOf<typeof Method.AgentAsk> = await client.call(Method.AgentAsk, {
        message: 'Explain this project',
    });

    console.log(answer.text);
} finally {
    client.close();
}
```

With a personal API key, omit `userId` from chat and stream requests; Nexa uses the authenticated user automatically. Display names are not user IDs.

The examples below use an authenticated `client`. `client.call()` accepts `Method` enum members; raw method strings are rejected by TypeScript.

## Conversations

Send a message without `conversationId` to create a conversation. Use the returned `sessionKey` for subsequent turns.

```ts
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';

const first: ResultOf<typeof Method.AgentAsk> = await client.call(Method.AgentAsk, {
    message: 'Help me build a website',
});

const next: ResultOf<typeof Method.AgentAsk> = await client.call(Method.AgentAsk, {
    conversationId: first.sessionKey,
    message: 'Use TypeScript',
});
```

List saved conversations, retrieve their messages, and resume using the selected session's `id`:

```ts
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { Session } from 'nexa-protocol/session/SessionTypes.js';

const sessions: ResultOf<typeof Method.SessionsList> = await client.call(Method.SessionsList, {
    limit: 50,
});
const session: Session | undefined = sessions[0];

if (session !== undefined) {
    const messages: ResultOf<typeof Method.SessionsMessages> = await client.call(
        Method.SessionsMessages,
        { id: session.id },
    );
    console.log(messages);

    await client.call(Method.AgentAsk, {
        conversationId: session.id,
        message: 'Continue where we left off',
    });
}
```

Nexa retains conversation history server-side. Save the `sessionKey` to resume after reconnecting. The result's `conversationId` belongs to the model provider; use `sessionKey` for gateway requests.

`await client.readHistorySnapshot(sessionKey)` reads the complete presentation journal,
including reasoning and tools. Pass a previous snapshot's `endCursor` to read only
new records. Large snapshots overlap up to 16 page requests, reserving half the
client's pending RPC capacity and at most 16 MiB of raw page lookahead. Pages are
decoded in journal order against one fixed snapshot boundary; every record is
validated, and failed reads cancel outstanding lookahead. The stored history is
preserved in full.

## Artifact sharing

Archived attachments are private by default. For an attachment from
`listSessionFiles`, pass its session key and attachment ID to
`getArtifactShare`, `setArtifactShare`, or `rotateArtifactShare`. The SDK
reports availability through `supportsArtifactShares`.

For a selected source or reconstructed website without a saved attachment, use
`supportsArtifactSnapshots` and `publishArtifactSnapshot(source, bytes, options)`.
`ArtifactSnapshotIdentity.target(source, bytes)` derives the private lookup for
the exact revision. The snapshot path accepts up to 10 MiB through the binary
transport and starts private until the owner explicitly publishes it.

Set `visibility: 'link'` to publish an artifact-only link. Anyone with the
returned token can open the artifact. Pass the token as the `artefact` query
parameter on the site's `/share` page. Set `visibility: 'private'` to revoke
access, or use `rotateArtifactShare` to replace the token while keeping the
artifact link-visible.

On gateways advertising `supportsArtifactShareList`, `listArtifactShares()`
returns a page of the authenticated owner's active links, newest first, with
their private targets and public descriptors. While the page has `next`, pass it
as `after` to read the following one.

## Conversation sharing

Conversations are private by default. On gateways advertising
`supportsConversationShares`, pass `{ sessionId }` to `getConversationShare`,
`setConversationShare`, `updateConversationShare`, or `rotateConversationShare`.

Set `visibility: 'link'` to capture the conversation's displayed transcript and
its saved files behind a public link. Anyone with the returned token can read
that capture; messages sent later are not included until the owner calls
`updateConversationShare`, which keeps the same token. Pass the token as the
`conversation` query parameter on the site's `/share` page. Set
`visibility: 'private'` to revoke access, or use `rotateConversationShare` to
replace the token. `listConversationShares()` returns a page of the
authenticated owner's active links, newest first, with their private targets,
titles, capture times and numbers of files. While the page has `next`, pass it as
`after` to read the following one.

## Streaming

```ts
import type { AskResult } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { TurnStream } from 'nexa-transport/stream';

const turn: TurnStream = client.stream({
    message: 'Review this project',
    reasoningEffort: 'xhigh',
});

for await (const event of turn) {
    switch (event.type) {
        case 'text':
            console.log(event.text);
            break;
        case 'tool-start':
            console.log(event.call);
            break;
        case 'tool-progress':
            console.log(event.update);
            break;
        case 'tool-finish':
            console.log(event.outcome);
            break;
    }
}

const result: AskResult = await turn.result;
```

Pass `conversationId` to continue an existing session. `turn.result` resolves with the final answer and session key.

Set `responseFormat: 'json'` on `agent.ask` or `client.stream()` to require a JSON final answer while retaining NEXA's tools and task verification. The gateway validates the entire response and repairs malformed drafts before releasing final text. The SDK requires the gateway's `jsonReplies` capability; it refuses older gateways that would silently ignore this setting. JSON validity does not replace task completion or application schema validation.

`finishReason: "stop"` means generation stopped normally. Check `incompleteReason` separately to determine whether NEXA verified task completion. The SDK preserves the final text and this reason for both `agent.ask` and streams. A requested text, code or package submission can complete its assigned task; execution assigned to another system is assessed by that system. An unfinished task retains a reason even when the response contains valid JSON.

Cancel with `await turn.cancel()`, an `AbortSignal`, or by breaking out of the iterator. Cancellation targets the server's run ID. Disconnecting rejects outstanding requests and ends active streams.

```ts
import type { TurnStream } from 'nexa-transport/stream';

const controller: AbortController = new AbortController();
const turn: TurnStream = client.stream(
    { message: 'Analyze the workspace' },
    { signal: controller.signal },
);

controller.abort();
```

## Shared investigations

Native `reverse_engineer` calls carry structured investigation receipts in tool
progress and final outcomes. They describe the shared task plan, dependency
edges, specialist states, retries and evidence provenance. They contain no query
capability fields. Revisions and timestamps remain decimal strings. Live
projections include at most 16 recent evidence records; specialists use
`reverse_evidence` to page through their entire shared index and read saved
observations. A `done` specialist has submitted a report; its claims still need
verification. A tool's `ok` result can contain a run with `partial` coverage,
which should remain visible.

## Media and artifacts

Attachments accept inline base64 or HTTP(S) URLs using Nexa content blocks.

```ts
await client.call(Method.AgentAsk, {
    message: 'Compare the image and document',
    attachments: [
        {
            type: 'image',
            source: { kind: 'url', url: 'https://example.com/photo.png' },
        },
        {
            type: 'document',
            source: { kind: 'url', url: 'https://example.com/report.pdf' },
        },
    ],
});
```

`NexaMedia` converts browser `File` and `Blob` objects into attachments:

| Helper                               | Content                        |
| ------------------------------------ | ------------------------------ |
| `NexaMedia.image(blob, title?)`      | Image                          |
| `NexaMedia.video(blob, title?)`      | Video container                |
| `NexaMedia.videoFrame(blob, title?)` | Ordered video frame            |
| `NexaMedia.document(blob, title?)`   | Document                       |
| `NexaMedia.nativeEvent(event)`       | Validated NCAP payload         |
| `NexaMedia.bytes(data)`              | Binary payload as `Uint8Array` |
| `NexaMedia.base64(bytes)`            | Base64 encoding                |
| `NexaMedia.fromBase64(text)`         | Base64 decoding                |

Receive delivered images, audio, videos, documents, and archives as raw bytes:

```ts
import type { ReceivedAttachment } from 'nexa-transport';

const stopFiles: () => void = client.onAttachment((file: ReceivedAttachment): void => {
    const blob: Blob = new Blob([file.data], { type: file.mimeType });
    console.log(file.filename, blob);
});
```

Each hello tells Nexa whether this client receives the files the agent sends, from whether an attachment handler is registered at that moment. Pass `onAttachment` to `NexaClient.connect` so the first connection declares it; a handler added after connecting counts from the next reconnect. A client that declares none gets each file's workspace path instead of the file. `client.acceptsAttachments` overrides the declaration.

With `hello.features.binaryMedia`, files up to 512 MiB use 256 KiB binary chunks. Inline uploads and live PCM audio also use binary WebSocket frames. Use `sendAudio(callId, bytes)` and `onAudio(listener)` for live audio. Register listeners before starting work; result attachment IDs match the received files.

Read native artifacts and video output from the event stream:

```ts
import type { NcapDelta } from 'nexa-protocol/ncap/DeltaTypes.js';
import type { TurnStream } from 'nexa-transport/stream';

import { NexaMedia } from 'nexa-transport/media';

const turn: TurnStream = client.stream({ message: 'Create a report' });

for await (const event of turn) {
    const native: NcapDelta | null = NexaMedia.nativeEvent(event);

    if (native?.artifact !== undefined) {
        console.log(native.artifact);
    }

    if (native?.video?.phase === 'chunk') {
        const bytes: Uint8Array<ArrayBuffer> = NexaMedia.bytes(native.video.data);
        console.log(bytes);
    }
}

await turn.result;
```

Tool results preserve content blocks, display metadata, and delivery receipts. Native events include rich blocks, graphs, tasks, research, artifacts, video, and voice. Available media capabilities depend on the connected provider. Server-local artifact paths require a separate authorized file-delivery integration.

## Events and approvals

```ts
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { ApprovalRequestedData } from 'nexa-protocol/gateway/ProtocolEventTypes.js';

import { EventName } from 'nexa-transport/events';

const unsubscribe: () => void = client.on(
    EventName.ApprovalRequested,
    (approval: ApprovalRequestedData): void => {
        console.log(approval.approvalId, approval.tool, approval.summary);
    },
);

const pending: ResultOf<typeof Method.ApprovalsList> = await client.call(Method.ApprovalsList, {});
console.log(pending);

unsubscribe();
```

Use `Method.ApprovalsResolve` with `{ approvalId, approved }` to submit the user's decision.

| Subscription                     | Purpose                         |
| -------------------------------- | ------------------------------- |
| `client.on(EventName, listener)` | Typed, validated event payloads |
| `client.onEvent(listener)`       | All server events               |
| `client.onSequenceGap(listener)` | Missing event detection         |
| `client.onClose(listener)`       | Connection termination          |

Each subscription returns a function that removes its listener. Use `Method.SessionsSubscribe` and `Method.SessionsUnsubscribe` with `{ sessionId }` to observe a session. Session events also include locally started turns; filter by stream ID when rendering both feeds.

## Connector instructions

`Method.ConnectorsInventory` includes account-owned `instructions` and `instructionsRevision`
alongside each computer's reported hardware and presence. Read exact preferences with
`Method.ConnectorsInstructionsGet` and `{ enrollmentId }`. To replace or clear them, call
`Method.ConnectorsInstructionsUpdate` with `{ enrollmentId, instructions, expectedRevision, requestId }`.
Both methods return `{ enrollmentId, instructions, revision }`. Revisions are exact decimal
strings; text is limited to 16384 UTF-8 bytes. Editing requires account write permission and the
provider's connector enrollment scope. Retain the complete original edit after uncertain delivery.

Nexa injects a cached account connector snapshot into agent context. Before a turn,
`Method.ConnectorsContextCheck` compares its `knownVersion` with the current server snapshot.
An unchanged version reuses the prompt text without transferring inventory. Changed versions
hydrate and verify matching pages before replacing the snapshot. Local edits also invalidate
the cache. The response includes exact `serverNowMs` and optional `nextTransitionAtMs` decimal
strings so time-derived presence can be checked at its next deadline. Cached presence and
custom instructions grant no device access; a failed check cannot establish freshness.

## Connector full-computer workspaces

`Method.ConnectorsHostStatus`, `Method.ConnectorsHostSubmit` and
`Method.ConnectorsHostResult` use the authenticated connection and require the provider's
separate full-computer capability plus current local consent. Pairing and confined file or
program permissions do not activate it. Submissions retain the observed grant, permanent
sequence, complete arguments and original request ID; poll the same job after uncertain
delivery. A terminal response includes `errorCode`: successful results require `null`, while
failed or indeterminate outcomes return a finite code without private OS diagnostics.
An indeterminate outcome never authorizes automatic replay.

Use `Method.ConnectorsWorkspaceSelectHost` with an owned conversation's `sessionId`,
`requestId`, `expectedRevision`, and the observed `environmentId`, `grantId`, `grantRevision`
to select that computer for subsequent turns. The returned `kind: 'host'` selection records
its native platform and directory. Each operation still checks current account and local
authority. `file_digest` and snapshot-bound `file_read` support native whole-file validation
without requiring Python on Windows.

## Authentication

For a gateway on another domain, have your website issue a short-lived, single-use
login ticket after verifying its own session. Supply `tokenProvider` to obtain a fresh
ticket before each socket opens, including automatic reconnects:

```ts
// Your website's authenticated ticket endpoint, called through its typed client.
declare function issueNexaTicket(): Promise<string>;
const client: NexaClient = await NexaClient.connect({
    url: 'wss://ai.dacely.com',
    tokenProvider: issueNexaTicket,
});
```

The provider runs once per connection attempt, never per RPC or on a timer. Expiring
a consumed ticket does not close the established socket. The backend still controls
session expiry and revocation. Keep tickets in memory; never persist them. Credentials
travel in the WebSocket upgrade query, so redact query strings in gateway access logs.
Do not combine `tokenProvider` with API keys, pairing or device credentials.
Closing the client while renewal is pending prevents a replacement socket from opening.

Connect with an API key, or supply `deviceId` alongside a paired-device token. For initial pairing, use `deviceId`, `deviceName`, and `pairingCode`. A newly issued credential is returned in `client.hello.auth.token`.

`client.hello.auth` contains the authenticated identity and scopes. `client.hello.features` lists supported methods, events, and capabilities.

Explicit API-key and device authentication use query parameters on the WebSocket upgrade. Use WSS, exclude credentials from application bundles, and redact connection queries in proxy logs. The SDK does not persist credentials. For a separately hosted frontend, add its exact origin to the gateway's `allowedOrigins` configuration.

## API

| Method family                                        | Operations                                                                 |
| ---------------------------------------------------- | -------------------------------------------------------------------------- |
| `Method.Agent*`                                      | Run turns, stream, steer, list/define agents                               |
| `Method.Sessions*`                                   | List/read/rename/delete, history, files, pins, input, retry, subscriptions |
| `Method.Tasks*`                                      | List, get, cancel                                                          |
| `Method.Approvals*`                                  | List, resolve                                                              |
| `Method.Jobs*`                                       | List, add, remove                                                          |
| `Method.Credit*`                                     | Budgets, summary, wallet and transaction history                           |
| `Method.Channels*`                                   | List, status, dead letters                                                 |
| `Method.Workspaces*`                                 | List, describe, create, destroy                                            |
| `Method.Devices*`                                    | List, approve, reject, revoke                                              |
| `Method.Accounts*`                                   | List, create, remove, usage                                                |
| `Method.Teams*`, `Method.Shares*`                    | List, create, set member, remove                                           |
| `Method.Config*`, `Method.LogsTail`, `Method.Health` | Configuration, logs, health                                                |
| `Method.DataUpload*`                                 | Stream large files into the account workspace                              |
| `Method.Processes*`                                  | List/log/input/resize/stop session-owned processes                         |
| `Method.Reverse*`                                    | Saved investigations and owner-scoped evidence reads                       |
| `Method.Roblox*`                                     | Account connections and owned telemetry queries                            |
| `Method.Workflows*`                                  | Drafts, planning, runs, models, publications, schedules, usage             |
| `Method.OfficeOwnerProof`, `Method.MediaAcknowledge` | Backend owner proof and SDK-managed delivery receipt                       |
| `Method.Voice*`                                      | Start, audio, stop                                                         |

For voice, `client.startVoice()` returns the call ID, sample rate, and frame size. Send mono PCM16 bytes with `client.sendAudio(callId, bytes)`, receive bytes through `onAudio` and caller transcripts through `onTranscript`, then finish with `client.stopVoice(callId)`. Binary-capable gateways use raw frames; the helpers retain the base64 RPC fallback for older gateways.

| Import                          | Exports                                |
| ------------------------------- | -------------------------------------- |
| `nexa-transport`                | `NexaClient`                           |
| `nexa-transport/events`         | `EventName`, event types               |
| `nexa-transport/media`          | `NexaMedia`                            |
| `nexa-transport/errors`         | `TransportError`, `TransportErrorCode` |
| `nexa-transport/options`        | Connection and call option types       |
| `nexa-transport/stream`         | `TurnStream` type                      |
| `nexa-transport/stream-options` | `StreamOptions` type                   |

## Configuration

| Option               | Default          |
| -------------------- | ---------------- |
| `connectTimeoutMs`   | 15 seconds       |
| `requestTimeoutMs`   | 60 seconds       |
| `maxPendingRequests` | 64               |
| `maxActiveStreams`   | 64               |
| `maxMessageBytes`    | 16 MiB           |
| `maxInboundBytes`    | 1026 MiB         |
| `turnTimeoutMs`      | 1 hour           |
| `maxBufferedEvents`  | 256 per stream   |
| `maxBufferedBytes`   | 8 MiB per stream |

Connection options are passed to `NexaClient.connect()`. Per-call `signal` and `timeoutMs` are passed as the third argument to `client.call()`. Stream options are passed as the second argument to `client.stream()`.

Pass `turnTimeoutMs: null` to leave turn completion to the server. Explicit cancellation remains available through `cancel()` or `signal`.

Blob helpers accept up to 300 MiB per attachment, with a combined upload limit of 512 MiB per request. Binary transfers use chunks of up to 256 KiB within the gateway's frame limits. A stream whose unread events exceed its buffer limits ends its iteration with a limit error; the run goes on, and `result` still settles. Active and queued binary uploads share a 513 MiB budget per client; excess uploads are rejected with a limit error. Queued uploads are released on cancellation, timeout, or disconnect. Outstanding attachment callbacks are limited to 64 deliveries and 513 MiB per client; exceeding either limit closes the connection. Reassembly, decoded working storage, unread turn events, in-progress project files and unfinished attachment consumers share `maxInboundBytes`. Its default 1026 MiB ceiling supports a 512 MiB file, and may be lowered. Clients in the same JavaScript realm share an additional 2052 MiB ceiling. Consumer completion returns credit before its receipt RPC replies; collection releases abandoned backing buffers without retaining disposed clients.

RPC cancellation stops local waiting; a server-side mutation may already have executed. Requests are not retried automatically. Established connections reconnect automatically unless `reconnect: false` is set. Successful session subscriptions and supported binary read watches are restored; refresh history and tasks in `onReconnect`. After a page reload, create a client and call `resumeSession(sessionKey)`. `close()` permanently stops reconnects. `TransportError.remote` preserves server error codes, retry information, and details.

## Gateway compatibility

Uses Nexa gateway protocol v1. The Nexa engine includes media delivery, chunked binary transfers, and browser pairing by default. No gateway patch is required.

The gateway advertises attachment support through `hello.features.attachments` and binary transfers through `hello.features.binaryMedia`. Browser pairing uses query-based device metadata and returns issued credentials in `hello.auth.token`. Use a current Nexa engine with this library to enable these capabilities.

## Development

TypeScript 7, Vite, Oxlint with type-aware rules, Prettier, and Vitest.

```bash
npm ci
npm run check
```

| Command                       | Purpose                                                     |
| ----------------------------- | ----------------------------------------------------------- |
| `npm run build`               | Build ESM bundles and declarations                          |
| `npm run typecheck`           | Check TypeScript contracts                                  |
| `npm run lint`                | Run type-aware Oxc checks                                   |
| `npm run format`              | Format source and documentation                             |
| `npm test`                    | Run library tests                                           |
| `npm run test:memory`         | Build and run forced-GC retention and memory stress tests   |
| `npm run test:memory:browser` | Run the two-tab Chrome memory stress test                   |
| `npm run docs:check`          | Compile TypeScript examples across README and documentation |
| `npm pack`                    | Build and package a release                                 |

Nexa's gateway suites that drive this client run in `dacely-cloud/nerva-integration` with
`npx vitest run --project nexa`.
| `npm run test:package` | Verify the packed package in an isolated consumer |

`npm run docs:check` also checks package import names against the export map and requires every public entry point in the index. Gateway tests additionally require the transport integration fixtures in that checkout and Google Chrome. Package verification requires a generated tarball.

See [Chat.ts](./examples/Chat.ts) and [Node.ts](./examples/Node.ts) for application examples.

---

<div align="center"><sub><a href="./LICENSE">Proprietary</a> · <a href="https://github.com/dacely-cloud">Dacely Cloud</a></sub></div>

### Text and image to 3D

The gateway uses Nexa's `generate_3d` tool, with Nerva configured for the desired
text/image backend and Blender installed for previews. These helpers build
**agent-mediated** turns; they do not invoke the model directly or bypass tool
approval. Generation availability and errors are reported by the agent.

```ts
import { NexaGeometry, NexaMedia } from 'nexa-transport/media';
import type { TurnStream } from 'nexa-transport/stream';

const unsubscribe: () => void = client.onAttachment((file) => {
    if (NexaMedia.geometryFormat(file) !== null) {
        const model: Blob = NexaMedia.geometryBlob(file);
        // Save the Blob or hand it to your GLB viewer.
    }
});
const turn: TurnStream = client.stream(NexaGeometry.text('A wooden treasure chest', { seed: 42 }));
for await (const event of turn) {
    // Render text, tool progress, and media events using the normal stream UI.
}
await turn.result;

// Or load a reference PNG (a browser File also works):
const reference: Blob = await (await fetch('/reference.png')).blob();
const imageTurn: TurnStream = client.stream(
    await NexaGeometry.image(reference, {
        resolution: 1024,
        seed: 42,
    }),
);
for await (const event of imageTurn) {
    // Keep an attachment subscription active to receive the model and previews.
}
await imageTurn.result;
unsubscribe();
```

Subscribe to attachments before starting each turn. References are bounded to
16 MiB; the backend validates PNG/JPEG pixels and the 4096-pixel dimension limit.
Text generation selects the configured text model; image generation selects
TRELLIS.2. If only TRELLIS.2 is configured, text first generates a reference image.
Leave steps unspecified for backend defaults. Images support 512/1024 resolution.
Outputs include a GLB and PNG previews; Gaussian PLY support depends on the model.
Nexa's optimized GLBs require Meshopt decoding: `MeshoptDecoder` is exported from
`nexa-transport/media` for viewer integration. Rigging and Roblox Studio import
are separate operations. See `examples/Geometry.ts` for subscription cleanup.

### Large data uploads

Use `uploadData` for original documents or datasets after resolving an explicit conversation target. Discovery accepts no bytes and acquires no machine. An unselected conversation needs a user-reviewed `data.upload.select` choice; a missing or offline target never falls back to the controller.

```ts
import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import type { DataUploadTarget } from 'nexa-protocol/analytics/DataUploadTargetTypes.js';
import type { TurnStream } from 'nexa-transport/stream';

declare const file: File;
const controller: AbortController = new AbortController();
const target: DataUploadTarget = await client.call(Method.DataUploadTarget, {
    sessionId: sessionKey,
});
if (
    target.kind === 'unselected' ||
    target.kind === 'unsupported' ||
    (target.kind === 'host' && target.state !== 'authorized')
) {
    throw new Error('Choose an available upload destination before reading the file.');
}
const requestId: string = crypto.randomUUID();
const uploaded: ConversationDataFile = await client.uploadData(file, file.name, {
    context: target.context,
    requestId,
    signal: controller.signal,
    onProgress: (bytes: bigint, total: bigint): void => console.log(bytes, total),
});
const turn: TurnStream = client.stream({
    conversationId: uploaded.context.sessionId,
    uploadedSources: [uploaded.id],
    message: `Analyze the entire dataset at ${JSON.stringify(uploaded.path)} using import_dataset and query_dataset.`,
});
```

For a new conversation, call `Method.DataUploadCreate` with a retained request ID. This reuses Nexa's empty-conversation creator without starting a model or managed VM. `DataUploadTarget` distinguishes an untouched selection, a selected full-computer connector, an explicitly configured local/normal workspace, and unsupported restricted selections. `data.upload.select` requires the exact target context, one immutable request ID and an explicit Host or normal-workspace choice. Its original receipt can differ from its latest target after a concurrent change; review that change instead of silently accepting it.

The required `DataUploadOptions.context` pins the conversation, selection revision and opaque owner/provider freshness commitment. The server independently rechecks ownership, provider, permissions and the actual acquired assignment before accepting bytes. Keep `requestId`, context and the file declaration unchanged for explicit recovery. Start reports an exact acknowledged offset and receiving/publishing/complete/canceled/unconfirmed state. Recovery resumes the same receiving source or observes its original publication; it never allocates a replacement for uncertainty. `DataUploadFailure` retains this original metadata and a known upload ID when available. A cancellation request alone does not prove native cleanup.

Slices are negotiated up to 4 MiB and reduced to the gateway's frame and memory budgets; only one source slice is in flight. Progress counts acknowledged bytes as `bigint`. Host uploads currently advertise a 1 GiB file limit and share a 2 GiB durable source budget with other native publications; normal managed uploads preserve their 100 GiB server limit. The browser UI caps individual attachments at 1 GiB. Native publication streams the same durable Mongo source without controller filesystem staging. Its final observation is caller-cancelable and bounded to six hours; each native operation has its own shorter bounds. A returned path is descriptive: send `uploadedSources` with the exact conversation so Nexa verifies the actual prepared target before interpreting it. The server must advertise the current `data.upload.*` contracts and grant write scope. For Node files, use a file-backed Blob to keep memory bounded. Upload alone makes no model call.

For inline CSV, TSV, JSON, JSONL, PDF and Office files, use `NexaMedia.document(file)`. It preserves `File.name` and infers the MIME type from the filename when the browser leaves `File.type` empty. Nexa can import structured attachments directly by their media ID using `import_dataset`, then run full-data SQL with `query_dataset`. Word `.docx` text is available through `extract_document`.

Workflow planning source metadata is available when `client.supportsWorkflowPlanningSources` is true. `Method.WorkflowsPlanningSources` accepts `{workflowId, after}` and returns an owner-scoped metadata page. Planning requests may include up to 16 explicit `sourceIds`; source-free request serialization stays compatible with older gateways. The SDK refuses source discovery and source-bearing requests if the method was not negotiated. The metadata types are in `nexa-protocol/workflows/planning/PlanningSourceTypes.js`. The current workspace entries require an adapter and confer no file access or workflow execution permission.

New planning replies may also include versioned `alignment` fingerprints generated by Nexa. The alignment types are in `nexa-protocol/workflows/planning/PlanningAlignmentTypes.js`. Fingerprints exclude card labels/layout and detect configuration or connection drift; they are not authorization or proof of execution readiness. Older stored replies may omit them.

### Workflow image price estimates

`Method.WorkflowsModelsImageQuote` accepts a workflow ID, node ID, exact provider/model, and bounded image settings. The request and result types are in `nexa-protocol/workflows/WorkflowImageQuoteTypes.js`. Check that the method was negotiated before calling it. The gateway authorizes the workflow owner before consulting the same account tariff used by run preparation.

Results retain exact microcent strings, request settings, pricing/capability references and a quote timestamp. A quote does not save the graph, create a run, reserve funds, generate an image, or establish provider account access. Invalidate an estimate when settings or the selected model change; run acceptance rechecks the price.

### Image model policies

`workflows.models.image.resolve` is an authenticated read-only preview for a configured image provider, an image policy and the settings of every connected render. The policy and evidence types are in `nexa-protocol/workflows/ImageModelPolicyTypes.js`, and the request and result types in `nexa-protocol/workflows/ImageResolutionTypes.js`. Image limits use a decimal-integer microcent ceiling per complete render, independently of text-token rates. Negotiate the method through the server hello before calling it. Previewing does not save a graph, generate an image or reserve credits.

Latest image run snapshots retain their exact provider/model, original policy evidence, supported settings and pricing reference. Failed or ambiguous resolution returns an explicit reason. A model listing is not a successful generation or billing check.

Investigation receipts may include an adaptive `plan` with evidence-linked
follow-ups, scope owners, dependency step ids and runtime states. Missing `plan`
means the receipt predates adaptive planning. Plan evidence ids can refer to
earlier records outside the latest evidence preview. Use the native shared evidence
index to page through those records.

### Regional context for Chat

With a gateway advertising `features.userRegion`, browser chat calls automatically include the
browser's locale and time zone. These are approximate regional preferences, not verified residence
or authorization. No GPS permission or external IP lookup is used. Node clients send no automatic
location. Applications can supply `userRegion: { countryCode: 'GB', timeZone: 'Europe/London' }` in
`ClientOptions` or an individual `agent.ask`/`agent.stream` request. Set `ClientOptions.userRegion`
to `null` to disable automatic hints. An explicitly requested place takes priority in answers;
generic news should balance regional and worldwide developments.
