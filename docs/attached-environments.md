# Attached environments

An API client can lend Nexa an environment it owns: a laptop, a CI container, a build machine, a
benchmark sandbox. The client attaches it to its own connection, names it in a turn, and answers
each command and file operation the turn's tools ask for. The environment lives as long as the
connection, and only that connection's turns can use it. Nexa never widens what the client chooses
to run: every operation is the client's to run or refuse.

Check `AttachedEnvironmentHost.supported(client)` before attaching; older gateways do not serve
`environments.*`.

## Serve a local directory (Node.js)

`NodeDirectoryEnvironment` answers every operation with Node's `child_process` and `fs`, confined
to one directory. `AttachedEnvironmentHost.attach` attaches it and serves its requests until you
detach it.

```ts
import { NexaClient } from 'nexa-transport';
import { AttachedEnvironmentHost } from 'nexa-transport/environments';
import { NodeDirectoryEnvironment } from 'nexa-transport/node-environment';
import type { AskResult } from 'nexa-protocol/gateway/ProtocolEventTypes.js';

const client: NexaClient = await NexaClient.connect({
    url: 'wss://nexa.example.com',
    apiKey: 'YOUR_API_KEY',
});
const local: NodeDirectoryEnvironment = new NodeDirectoryEnvironment({ root: '/home/me/project' });
const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
    client,
    local.definition('My laptop', 'Node 22 and pnpm; the repository is checked out here'),
    local,
);
try {
    const answer: AskResult = await client.stream({
        message: 'Run the test suite and fix the first failure',
        attachedEnvironments: [host.id],
    }).result;
    console.log(answer.text);
} finally {
    await host.detach();
    client.close();
}
```

The first id in `attachedEnvironments` is the turn's workspace: its file and shell tools run
there, starting at the environment's root. Further ids stay available to Maestro, which can place
sub-agents on any of them.

## Offer the Roblox editor on Linux

Set `robloxStudio: true` on the attachment definition only when the host has Nexa's Roblox editor
at `/usr/local/bin/nexa-roblox-editor`, `/usr/bin/python3` and a writable workspace. The host must accept
foreground commands with literal arguments and stdin, stat, rename and recursive cleanup.
Check `AttachedEnvironmentHost.robloxStudioSupported(client)` for gateway support. Older gateways
receive the ordinary attachment. Replicas must opt in individually and their source must also
offer the Roblox editor. Keep the same grant and workspace when reconnecting with a key.

This capability covers local place editing and playtesting. Account access and publishing
require separate authorization. Offer the user's Studio MCP server through `mcpServers` when
available so agents can prioritize their live Studio session.

## Write your own handlers

Implement `AttachedEnvironmentHandlers` to run operations anywhere: inside a container, over SSH,
in a VM you manage. Each handler receives the operation and a context whose `signal` aborts when
the environment is detached or the connection is lost.

| Operation | Answer                                                                              |
| --------- | ----------------------------------------------------------------------------------- |
| `exec`    | `{ kind: 'exec', exitCode, signal, timedOut, stdout, stderr }` after it finishes    |
| `read`    | `{ kind: 'read', data }` with the whole file in base64                              |
| `write`   | `{ kind: 'done' }` after writing the whole file (`parents` creates missing parents) |
| `list`    | `{ kind: 'list', entries }` with each entry's `name` and `type`                     |
| `stat`    | `{ kind: 'stat', type, size, modifiedAt, mode }` (`modifiedAt` in epoch ms)         |
| `remove`  | `{ kind: 'done' }`; directories only when `recursive` is true                       |

Paths are absolute paths in the environment's own syntax. An `exec` without `argv` is a command
line for the platform shell (`/bin/sh -c`, or `cmd.exe` on Windows); with `argv`, `command` is the
program and `argv` holds its arguments, without the program name. `timeoutMs`, when present, is
yours to enforce: report `timedOut: true` and a null `exitCode`.

Throw `AttachedEnvironmentFailure` to answer with an error code: `not-found` for a missing path or
program, `denied` for a refusal, `unsupported` or `unavailable` for an operation the environment
can never or cannot now perform, `failed` for anything else. Any other thrown error is answered as
`failed` with its message.

```ts
import {
    AttachedEnvironmentFailure,
    AttachedEnvironmentHost,
    type AttachedEnvironmentHandlers,
} from 'nexa-transport/environments';
import type { AttachedEnvironmentExecResult } from 'nexa-protocol/environments/AttachedEnvironmentTypes.js';

declare const runInContainer: (
    command: string,
    cwd: string,
) => Promise<AttachedEnvironmentExecResult>;
const refuse: () => never = (): never => {
    throw new AttachedEnvironmentFailure('denied', 'This sandbox only runs commands');
};
const sandbox: AttachedEnvironmentHandlers = {
    exec: (operation) => runInContainer(operation.command, operation.cwd),
    read: async () => refuse(),
    write: async () => refuse(),
    list: async () => refuse(),
    stat: async () => refuse(),
    remove: async () => refuse(),
};
const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
    client,
    { name: 'Build container', platform: 'linux', root: '/src' },
    sandbox,
    { onError: (error: Error): void => console.error(error.message) },
);
```

## Offer MCP tools

When `AttachedEnvironmentHost.mcpSupported(client)` is true, declare the server names in
`mcpServers` on the attachment and implement the optional `mcp(operation, context)` handler.
Keep server URLs, launch commands and credentials in the host. Authorize each request against
the workspace identified by `context.environment` and stop processing when `context.signal` aborts.
A replica can offer only servers that its source already offers.

For `mcp-list`, pass the optional opaque `cursor` to the named server's `tools/list`. For
`mcp-call`, pass `name` and `arguments` to `tools/call`. Return `{ kind: 'mcp-result', result }`
with the complete result object, including any `nextCursor`, content, structured output, metadata
and tool-level `isError` flag. Throw `AttachedEnvironmentFailure` on transport or JSON-RPC failures.

The owner may declare up to 64 distinct server names. Server and tool names allow 1 to 256
UTF-16 code units each and exclude control characters. Each arguments or result object must fit
in 4 MiB of UTF-8 JSON and the gateway frame. Oversized responses fail as a whole. MCP requests
end on disconnect, even for keyed environments.

## Offer replicas

Maestro can run several builders side by side, each in its own copy of the environment, and move
the winner's files back. Give the host a replica provider and it offers that when the gateway
advertises `attachedReplicas` (check `AttachedEnvironmentHost.replicasSupported(client)`); on
other gateways the provider is never used. The contract is in nexa-protocol's
`docs/attached-environment-replicas.md`.

```ts
import {
    AttachedEnvironmentHost,
    type AttachedEnvironmentHandlers,
    type AttachedEnvironmentReplicaProvider,
} from 'nexa-transport/environments';

declare const sandbox: AttachedEnvironmentHandlers;
declare const containers: AttachedEnvironmentReplicaProvider<string>;
const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
    client,
    { name: 'Build container', platform: 'linux', root: '/src' },
    sandbox,
    { replicas: containers },
);
```

| Provider method        | Does                                                                             |
| ---------------------- | -------------------------------------------------------------------------------- |
| `replicate(operation)` | Copies the environment as it is now; returns its definition, handlers and handle |
| `promote(replica, op)` | Carries the replica's created, changed and removed files into the source         |
| `discard(replica)`     | Destroys the copy; the host has already detached it                              |

The host attaches each copy on the same connection with `replicaOf` set to the source, serves it
with the handlers `replicate` returned (a copy that returns its own `replicas` provider can be
replicated too), and answers Nexa with the attached view. It discards a copy when Nexa asks, when
Nexa did not accept the replicate answer (the request was cancelled), when the source is detached
and after a reconnect, so no copy outlives its use. `host.replicaCount` counts the copies held.

For an optional sibling from the same snapshot, set `replicaReservations: true` in the source
definition and supply `reservations` on the provider. The host advertises this only on a compatible
connection. A provider may return one opaque `reservation` when `operation.reserve` is true.
Bound storage before returning it. Keep the identifier out of logs. The host can then ask
`reservations.materialize` to open an independent copy of the saved state exactly once.
Report a lost snapshot as unavailable. Never read the current source as a substitute.
`reservations.release` frees unused state on cancellation, disconnect, refusal or detach and must
accept repeated calls. Discarding the first copy leaves the snapshot available.

Refuse with `AttachedEnvironmentFailure`: `unsupported` when the environment can never be copied,
`unavailable` when it cannot be now. A failed `promote` must leave the source unchanged; when it
could not be restored, throw `new AttachedEnvironmentFailure('failed', message, { partial: true })`.

## Limits and lifetime

- Requests are served concurrently; answer each one once. Nexa waits for an answer as long as the
  operation takes and stops waiting only when the turn is cancelled or the connection closes.
- One answer is one gateway frame. The host keeps the end of command output that would not fit
  (and says how much it dropped), and answers a file or listing too large for a frame with
  `failed`. Writes larger than one frame are refused by Nexa before they are sent.
- A connection can attach up to 1024 environments. Attaching more connections has no limit.
- After a reconnect the host attaches the environment again under a new id. Observe it with
  `host.onAttach(listener)` and use the new `host.id` in later turns; turns that named the old id
  fail their remaining operations. Pass `{ reattach: false }` to stop instead.
- Pass `{ key }` (a value unique to the environment among the account's environments, such as a
  trial or sandbox id) when the gateway advertises `attachedEnvironmentKeys`: the environment then
  keeps its id across reconnects, gateway restarts and replicas, and the turns that use it keep
  running while the client reconnects. Requests Nexa sends again after a reconnect are answered
  once: one still running is answered when it finishes, one already answered gets the same answer
  again (the last 64 answers are kept). Stream such a turn with `{ resumable: true }` so the
  stream survives the reconnect and ends with the turn's own end event, even when a restarted or
  another gateway process continues the run.
- `host.detach()` (or `await using`) detaches the environment, aborts the handlers still running
  and waits for them.
