// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type {
    AttachedEnvironment,
    AttachedEnvironmentDoneResult,
    AttachedEnvironmentExcelText,
    AttachedEnvironmentExcelTextResult,
    AttachedEnvironmentExec,
    AttachedEnvironmentExecResult,
    AttachedEnvironmentList,
    AttachedEnvironmentListResult,
    AttachedEnvironmentMcpCall,
    AttachedEnvironmentMcpList,
    AttachedEnvironmentMcpResult,
    AttachedEnvironmentPdfPage,
    AttachedEnvironmentPdfPageResult,
    AttachedEnvironmentPdfText,
    AttachedEnvironmentPdfTextResult,
    AttachedEnvironmentRead,
    AttachedEnvironmentReadResult,
    AttachedEnvironmentRemove,
    AttachedEnvironmentStat,
    AttachedEnvironmentStatResult,
    AttachedEnvironmentWrite,
} from 'nexa-protocol/environments/AttachedEnvironmentTypes.js';

/** What a handler knows about the request it serves. */
export interface AttachedEnvironmentRequestContext {
    /** Aborted when the environment is detached, the host closes or the connection is lost. */
    readonly signal: AbortSignal;
    /** The environment the request is for. */
    readonly environment: AttachedEnvironment;
    /** The request id Nexa assigned. */
    readonly requestId: string;
}

/**
 * Runs the operations Nexa asks an attached environment for.
 *
 * @remarks
 * Paths are absolute paths in the environment's own syntax. An `exec` without `argv` is a command
 * line for the platform shell; with `argv`, `command` is the program and `argv` its arguments.
 * Throw {@link AttachedEnvironmentFailure} to answer with an error code; any other error is
 * answered as `failed`. Each handler decides what it is willing to run: Nexa never widens it.
 * A handler that opts in to scoped execution must enforce the requested deadline and only confirm
 * cleanup after joining the exact command's entire owned process tree.
 */
export interface AttachedEnvironmentHandlers {
    /** Runs a command to completion and returns its exit status and output. */
    exec(
        operation: AttachedEnvironmentExec,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentExecResult>;
    /** Reads a whole file. */
    read(
        operation: AttachedEnvironmentRead,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentReadResult>;
    /** Publishes bounded text only after joining its isolated decode and retaining the file's read grant. */
    pdfText?(
        operation: AttachedEnvironmentPdfText,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentPdfTextResult>;
    /** Optional isolated rendering of one authorized physical PDF page. */
    pdfPage?(
        operation: AttachedEnvironmentPdfPage,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentPdfPageResult>;
    /** Reads an authorized legacy workbook and joins its isolated decoder before returning text. */
    excelText?(
        operation: AttachedEnvironmentExcelText,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentExcelTextResult>;
    /**
     * Lists tools or calls one on an explicitly offered server. Retain complete MCP results,
     * including tool-level errors. Stop work when the connection-bound signal aborts.
     */
    mcp?(
        operation: AttachedEnvironmentMcpList | AttachedEnvironmentMcpCall,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentMcpResult>;
    /** Writes a whole file. */
    write(
        operation: AttachedEnvironmentWrite,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentDoneResult>;
    /** Lists a directory. */
    list(
        operation: AttachedEnvironmentList,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentListResult>;
    /** Describes one path. */
    stat(
        operation: AttachedEnvironmentStat,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentStatResult>;
    /** Removes a path; directories only with `recursive`. */
    remove(
        operation: AttachedEnvironmentRemove,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentDoneResult>;
}
