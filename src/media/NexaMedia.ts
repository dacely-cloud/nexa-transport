import type { ReceivedAttachment } from 'nexa-protocol/media/BinaryMedia.js';
export { MeshoptDecoder } from 'meshoptimizer/decoder';
import type { InboundAttachment } from 'nexa-protocol/gateway/AttachmentTypes.js';
import { VoiceNoteLimits } from 'nexa-protocol/gateway/VoiceNoteLimits.js';
import type { StreamAccepted } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { Base64ByteSource } from 'nexa-protocol/media/interface/Base64ByteSource.js';
import type {
    SessionMessageData,
    WireTurnEvent,
} from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { JsonValue } from 'nexa-protocol/json/JsonValue.js';
import type { NcapDelta } from 'nexa-protocol/ncap/DeltaTypes.js';
import type { BinarySource } from 'nexa-protocol/providers/Types.js';
import { native } from 'nexa-protocol/schema/Validators.js';
/** Metadata shared by the stream acknowledgement, user message and saved history. */
export interface VoiceNote {
    /** Read with downloadSessionFile on the owning session. */
    readonly attachmentId: string;
    readonly byteLength: number;
    readonly durationMs: number;
    /** 64 normalized peaks, ordered from the beginning of the clip. */
    readonly waveform: readonly number[];
    /** Final transcript in the engine’s configured mode (clean by default). */
    readonly transcript: string;
}

/** Creates protocol media blocks and decodes rich native payloads without platform imports. */
export class NexaMedia {
    /** The largest file in a request. It is held as base64, and a V8 string ends at 384 MiB of file. */
    public static readonly MAX_UPLOAD_BYTES: number = 300 * 1024 * 1024;

    /** Creates a 3D upload using the gateway's file carrier; bytes determine the stored asset kind. */
    public static async model3d(
        blob: Blob,
        title: string | undefined = NexaMedia.#filename(blob),
    ): Promise<InboundAttachment> {
        if (blob.size === 0 || blob.size > NexaMedia.MAX_UPLOAD_BYTES) {
            throw new RangeError('3D media must be between 1 byte and 300 MiB');
        }
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const format = NexaMedia.geometryFormat({ data: bytes, mimeType: blob.type });
        if (format === null) {
            throw new TypeError('Expected a GLB or PLY asset');
        }
        return NexaMedia.document(
            new Blob([bytes], {
                type: format === 'glb' ? 'model/gltf-binary' : 'application/x-ply',
            }),
            title,
        );
    }
    /** Identifies received 3D files by both their MIME type and binary header. */
    public static geometryFormat(
        file: Pick<ReceivedAttachment, 'data' | 'mimeType'>,
    ): 'glb' | 'ply' | null {
        const bytes = file.data;
        const header = new TextDecoder().decode(bytes.subarray(0, 128));
        if (
            file.mimeType === 'model/gltf-binary' &&
            bytes.length >= 12 &&
            header.startsWith('glTF')
        ) {
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            if (view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.length) {
                throw new TypeError('Invalid GLB version or length');
            }
            return 'glb';
        }
        if (
            file.mimeType === 'application/x-ply' &&
            /^ply\r?\nformat (ascii|binary_little_endian|binary_big_endian) 1\.0\r?\n/.test(header)
        ) {
            return 'ply';
        }
        return null;
    }
    /** Creates a browser-renderable/downloadable Blob; callers own and revoke any object URLs. */
    public static geometryBlob(file: Pick<ReceivedAttachment, 'data' | 'mimeType'>): Blob {
        if (NexaMedia.geometryFormat(file) === null) {
            throw new TypeError('Expected GLB or PLY media');
        }
        return new Blob([file.data], { type: file.mimeType });
    }

    /** Encodes an image Blob as an inline Nexa attachment. */
    public static async image(
        blob: Blob,
        title: string | undefined = NexaMedia.#filename(blob),
    ): Promise<InboundAttachment> {
        return {
            type: 'image',
            source: await NexaMedia.#source(blob),
            ...(title === undefined ? {} : { title }),
        };
    }
    /** Encodes a video Blob as an inline Nexa attachment. */
    public static async video(
        blob: Blob,
        title: string | undefined = NexaMedia.#filename(blob),
    ): Promise<InboundAttachment> {
        return {
            type: 'video',
            source: await NexaMedia.#source(blob),
            ...(title === undefined ? {} : { title }),
        };
    }
    /** Encodes a document Blob as an inline attachment, preserving File.name unless title overrides it. */
    public static async document(
        blob: Blob,
        title: string | undefined = NexaMedia.#filename(blob),
    ): Promise<InboundAttachment> {
        return {
            type: 'document',
            source: await NexaMedia.#source(blob, blob.type || NexaMedia.#documentMime(title)),
            ...(title === undefined ? {} : { title }),
        };
    }
    /** Send as the sole attachment of an empty message for server-side transcription. */
    public static voiceNote(wav: Uint8Array): InboundAttachment {
        const samples: number = (wav.byteLength - VoiceNoteLimits.headerBytes) / 4;
        if (
            !Number.isInteger(samples) ||
            samples < VoiceNoteLimits.minSamples ||
            samples > VoiceNoteLimits.maxSamples
        ) {
            throw new RangeError('Voice notes must be between 20 ms and 10 minutes');
        }
        const view: DataView = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
        if (
            view.getUint32(0) !== 0x52494646 || // RIFF
            view.getUint32(4, true) !== wav.byteLength - 8 ||
            view.getUint32(8) !== 0x57415645 || // WAVE
            view.getUint32(12) !== 0x666d7420 || // fmt
            view.getUint32(16, true) !== 16 ||
            view.getUint16(20, true) !== 3 ||
            view.getUint16(22, true) !== 1 ||
            view.getUint32(24, true) !== 16_000 ||
            view.getUint32(28, true) !== 64_000 ||
            view.getUint16(32, true) !== 4 ||
            view.getUint16(34, true) !== 32 ||
            view.getUint32(36) !== 0x64617461 || // data
            view.getUint32(40, true) !== wav.byteLength - 44
        ) {
            throw new TypeError('Expected a mono 16 kHz float32 WAV with a 44-byte header');
        }
        return {
            type: 'document',
            title: 'voice-note.wav',
            source: { kind: 'base64', mediaType: 'audio/wav', data: NexaMedia.base64(wav) },
        };
    }

    /** Validates the optional server receipt even on protocol releases with extensible messages. */
    public static readVoiceNote(message: StreamAccepted | SessionMessageData): VoiceNote | null {
        if (!('voiceNote' in message) || message.voiceNote === undefined) {
            return null;
        }
        const note: unknown = message.voiceNote;
        if (
            !isJsonRecord(note) ||
            typeof note['attachmentId'] !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
                note['attachmentId'],
            ) ||
            typeof note['byteLength'] !== 'number' ||
            note['byteLength'] % 4 !== 0 ||
            note['byteLength'] < 1324 ||
            note['byteLength'] > VoiceNoteLimits.maxBytes ||
            note['durationMs'] !== Math.round((note['byteLength'] - 44) / 64) ||
            typeof note['transcript'] !== 'string' ||
            note['transcript'].length > 65_536 ||
            !note['transcript'].trim() ||
            !Array.isArray(note['waveform']) ||
            note['waveform'].length !== 64 ||
            !note['waveform'].every(
                (peak: unknown): peak is number =>
                    typeof peak === 'number' && peak >= 0 && peak <= 1,
            )
        ) {
            throw new TypeError('Invalid voice note receipt');
        }
        return {
            attachmentId: note['attachmentId'],
            byteLength: note['byteLength'],
            durationMs: note['durationMs'],
            waveform: note['waveform'],
            transcript: note['transcript'],
        };
    }

    /** Encodes one ordered frame; consecutive frames form one clip. */
    public static async videoFrame(
        blob: Blob,
        title: string | undefined = NexaMedia.#filename(blob),
    ): Promise<InboundAttachment> {
        return {
            type: 'video-frame',
            source: await NexaMedia.#source(blob),
            ...(title === undefined ? {} : { title }),
        };
    }
    /** Decodes public NCAP media, artifacts and indexing status. */
    public static nativeEvent(event: WireTurnEvent): NcapDelta | null {
        if (event.type !== 'native' || event.source !== 'ncap' || event.data === 0) {
            return null;
        }
        if (!isJsonRecord(event.data)) {
            throw new TypeError('Expected an NCAP data object');
        }
        const data: Record<string, JsonValue> = { ...event.data };
        if (data['graph'] !== undefined) {
            const graph: JsonValue = data['graph'];
            const phase: JsonValue | undefined = isJsonRecord(graph) ? graph['phase'] : undefined;
            if (phase === 'begin' || phase === 'end') {
                data['graph'] = { phase };
            } else {
                delete data['graph'];
            }
        }
        if (data['voice'] !== undefined) {
            data['voice'] = Array.from(NexaMedia.bytes(data['voice']));
        }
        if (isJsonRecord(data['video']) && data['video']['phase'] === 'chunk') {
            data['video'] = {
                ...data['video'],
                data: Array.from(NexaMedia.bytes(data['video']['data'])),
            };
        }
        if (
            isJsonRecord(data['geometry']) &&
            (data['geometry']['phase'] === 'chunk' || data['geometry']['phase'] === 'preview')
        ) {
            data['geometry'] = {
                ...data['geometry'],
                data: Array.from(NexaMedia.bytes(data['geometry']['data'])),
            };
        }
        if (!native(data)) {
            throw new TypeError('Invalid NCAP event payload');
        }
        return data;
    }
    /** Reconstructs bytes from JSON-serialized Uint8Array records or array payloads, or copies a binary view. */
    public static bytes(value: JsonValue | Uint8Array | undefined): Uint8Array<ArrayBuffer> {
        if (!Array.isArray(value) && !isJsonRecord(value)) {
            throw new TypeError('Expected binary JSON');
        }
        const length: number = Array.isArray(value) ? value.length : Object.keys(value).length;
        if (length > 16 * 1024 * 1024) {
            throw new RangeError('Binary payload exceeds 16 MiB');
        }
        const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(length);
        for (let index: number = 0; index < length; index += 1) {
            const byte: unknown = Array.isArray(value)
                ? value[index]
                : Reflect.get(value, String(index));
            if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) {
                throw new TypeError('Expected contiguous byte values');
            }
            bytes[index] = byte;
        }
        return bytes;
    }
    /** Encodes PCM16 or another binary payload for a base64 protocol field. */
    public static base64(bytes: Uint8Array): string {
        const native: Base64ByteSource = bytes;
        if (typeof native.toBase64 === 'function') {
            return native.toBase64();
        }
        // Align every non-final slice to base64 triplets so padding appears only at the end.
        const chunks: string[] = [];
        for (let offset: number = 0; offset < bytes.length; offset += 8190) {
            chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 8190))));
        }
        return chunks.join('');
    }
    /** Decodes a base64 protocol field into bytes for playback or saving. */
    public static fromBase64(value: string): Uint8Array<ArrayBuffer> {
        const binary: string = atob(value);
        const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(binary.length);
        for (let index: number = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return bytes;
    }
    /** Reads browser File metadata structurally, including Files supplied by another realm. */
    static #filename(blob: Blob): string | undefined {
        return 'name' in blob && typeof blob.name === 'string' ? blob.name : undefined;
    }

    /** Browsers may omit File.type for structured data and office documents. */
    static #documentMime(filename: string | undefined): string {
        const extension: string = filename?.split('.').at(-1)?.toLowerCase() ?? '';
        const formats: Readonly<Record<string, string>> = {
            csv: 'text/csv',
            tsv: 'text/tab-separated-values',
            json: 'application/json',
            jsonl: 'application/x-ndjson',
            ndjson: 'application/x-ndjson',
            txt: 'text/plain',
            md: 'text/markdown',
            xml: 'application/xml',
            pdf: 'application/pdf',
            doc: 'application/msword',
            docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        };
        return (
            (Object.hasOwn(formats, extension) ? formats[extension] : undefined) ??
            'application/octet-stream'
        );
    }

    static async #source(blob: Blob, mediaType: string = blob.type): Promise<BinarySource> {
        if (blob.size === 0 || blob.size > NexaMedia.MAX_UPLOAD_BYTES) {
            throw new RangeError('Inline media must be between 1 byte and 300 MiB');
        }
        if (mediaType.length === 0) {
            throw new TypeError('Media Blob needs a MIME type');
        }
        return {
            kind: 'base64',
            mediaType,
            data: NexaMedia.base64(new Uint8Array(await blob.arrayBuffer())),
        };
    }
}
/** Narrows an extensible protocol field without discarding its contents. */
function isJsonRecord(value: unknown): value is Readonly<Record<string, JsonValue>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
