import {
	getSandbox,
	InvalidProcessCwdError,
	ProcessAbortedError,
	ProcessSpawnFailedError,
	ProcessWaitTimeoutError,
	type SandboxProcess,
} from "@cloudflare/sandbox";
import { ErrorCode } from "@cloudflare/sandbox/errors";
import { Context, Effect, Layer, Predicate, Schema } from "effect";
import { CloudflareEnv, WorkerExecutionContext } from "../platform/env.ts";
import { errorMessage, InvalidArgumentError, UnavailableError } from "../platform/errors.ts";

export const DEFAULT_BASH_TIMEOUT_MS = 30_000;
export const MIN_BASH_TIMEOUT_MS = 1_000;
export const MAX_BASH_TIMEOUT_MS = 60_000;

const MAX_SANDBOX_OUTPUT_BYTES = 24_000;
const LOCAL_WAIT_GRACE_MS = 10_000;
const KILL_TIMEOUT_MS = 5_000;
const SIGKILL = 9;
const SANDBOX_SLEEP_AFTER = "2m";
const SANDBOX_CONTAINER_TIMEOUTS = {
	instanceGetTimeoutMS: 15_000,
	portReadyTimeoutMS: 30_000,
} as const;

const INVALID_ARGUMENT_ERROR_NAMES = new Set(["InvalidProcessCwdError", "ProcessSpawnFailedError"]);
const INVALID_ARGUMENT_ERROR_CODES = new Set<string>([
	ErrorCode.INVALID_PROCESS_CWD,
	ErrorCode.PROCESS_SPAWN_FAILED,
]);

class SandboxInvalidArgumentError extends Schema.TaggedError<
	SandboxInvalidArgumentError,
	{ readonly brand: unique symbol }
>()("SandboxInvalidArgumentError", {
	message: Schema.String,
}) {}

class SandboxAbortedError extends Schema.TaggedError<
	SandboxAbortedError,
	{ readonly brand: unique symbol }
>()("SandboxAbortedError", {}) {}

class SandboxWaitTimeoutError extends Schema.TaggedError<
	SandboxWaitTimeoutError,
	{ readonly brand: unique symbol }
>()("SandboxWaitTimeoutError", {}) {}

class SandboxExecError extends Schema.TaggedError<
	SandboxExecError,
	{ readonly brand: unique symbol }
>()("SandboxExecError", {
	detail: Schema.String,
}) {}

type SandboxFailure =
	| SandboxInvalidArgumentError
	| SandboxAbortedError
	| SandboxWaitTimeoutError
	| SandboxExecError;

export interface BashExecutionRequest {
	readonly uid: string;
	readonly chatId: string;
	readonly command: string;
	readonly cwd?: string;
	readonly timeoutMs: number;
	readonly abortSignal?: AbortSignal;
}

export interface BashExecutionResult {
	readonly exitCode: number | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
	readonly truncated: boolean;
	readonly signal?: number;
}

async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function extractSandboxErrorCode(error: unknown): string | undefined {
	if (!Predicate.isObject(error)) {
		return undefined;
	}
	if ("errorResponse" in error && Predicate.isObject(error.errorResponse)) {
		const response = error.errorResponse;
		if ("code" in response && Predicate.isString(response.code)) {
			return response.code;
		}
	}
	if ("code" in error && Predicate.isString(error.code)) {
		return error.code;
	}
	return undefined;
}

function classifySandboxError(error: unknown, signal?: AbortSignal): SandboxFailure {
	if (error instanceof SandboxAbortedError) {
		return error;
	}
	const name = error instanceof Error ? error.name : "";
	const code = extractSandboxErrorCode(error) ?? "";
	if (
		error instanceof InvalidProcessCwdError ||
		error instanceof ProcessSpawnFailedError ||
		INVALID_ARGUMENT_ERROR_NAMES.has(name) ||
		INVALID_ARGUMENT_ERROR_CODES.has(code)
	) {
		return new SandboxInvalidArgumentError({ message: errorMessage(error) });
	}
	if (
		signal?.aborted ||
		error instanceof ProcessAbortedError ||
		name === "ProcessAbortedError" ||
		code === ErrorCode.PROCESS_ABORTED
	) {
		return new SandboxAbortedError();
	}
	if (
		error instanceof ProcessWaitTimeoutError ||
		name === "ProcessWaitTimeoutError" ||
		code === ErrorCode.PROCESS_WAIT_TIMEOUT
	) {
		return new SandboxWaitTimeoutError();
	}
	return new SandboxExecError({ detail: errorMessage(error) });
}

function scheduleProcessKill(
	ctx: Pick<ExecutionContext, "waitUntil">,
	procPromise: Promise<SandboxProcess>,
): void {
	ctx.waitUntil(
		procPromise
			.then(async (proc) => {
				let timer: ReturnType<typeof setTimeout> | undefined;
				try {
					await Promise.race([
						proc.kill(SIGKILL),
						new Promise<void>((resolve) => {
							timer = setTimeout(resolve, KILL_TIMEOUT_MS);
						}),
					]);
				} finally {
					if (timer !== undefined) {
						clearTimeout(timer);
					}
					proc[Symbol.dispose]();
				}
			})
			.catch(() => undefined),
	);
}

async function executeBashCommand(
	env: Env,
	ctx: Pick<ExecutionContext, "waitUntil">,
	request: BashExecutionRequest,
	signal: AbortSignal,
): Promise<BashExecutionResult> {
	const [userHash, chatHash] = await Promise.all([
		sha256Hex(request.uid),
		sha256Hex(request.chatId),
	]);
	if (signal.aborted) {
		throw new SandboxAbortedError();
	}

	const sandbox = getSandbox(env.SANDBOX, `user-${userHash.slice(0, 48)}`, {
		sleepAfter: SANDBOX_SLEEP_AFTER,
		containerTimeouts: SANDBOX_CONTAINER_TIMEOUTS,
	});
	const chatWorkspace = `/workspace/${chatHash.slice(0, 32)}`;
	const command: readonly [string, ...string[]] =
		request.cwd === undefined
			? [
					"/bin/bash",
					"-c",
					'mkdir -p -- "$1" && cd -- "$1" && exec /bin/bash -lc "$2"',
					"--",
					chatWorkspace,
					request.command,
				]
			: ["/bin/bash", "-lc", request.command];

	const execPromise = sandbox.exec(command, {
		cwd: request.cwd,
		timeout: request.timeoutMs,
	});
	let onExecAbort: (() => void) | undefined;
	const proc = await Promise.race([
		execPromise,
		new Promise<never>((_resolve, reject) => {
			onExecAbort = () => {
				scheduleProcessKill(ctx, execPromise);
				reject(new SandboxAbortedError());
			};
			signal.addEventListener("abort", onExecAbort, { once: true });
		}),
	]).finally(() => {
		if (onExecAbort) {
			signal.removeEventListener("abort", onExecAbort);
		}
	});

	let killScheduled = false;
	try {
		if (signal.aborted) {
			throw new SandboxAbortedError();
		}
		const output = await proc.output({
			encoding: "utf8",
			maxBytes: MAX_SANDBOX_OUTPUT_BYTES,
			timeout: request.timeoutMs + LOCAL_WAIT_GRACE_MS,
			signal,
		});
		return {
			exitCode: output.exitCode,
			stdout: output.stdout,
			stderr: output.stderr,
			timedOut: output.timedOut,
			truncated: output.truncated,
			...(output.signal !== undefined ? { signal: output.signal } : {}),
		};
	} catch (error) {
		const failure = classifySandboxError(error, signal);
		if (failure._tag === "SandboxAbortedError" || failure._tag === "SandboxWaitTimeoutError") {
			killScheduled = true;
			scheduleProcessKill(ctx, Promise.resolve(proc));
		}
		throw error;
	} finally {
		if (!killScheduled) {
			proc[Symbol.dispose]();
		}
	}
}

export class ChatSandbox extends Context.Service<
	ChatSandbox,
	{
		readonly runBash: (
			request: BashExecutionRequest,
		) => Effect.Effect<BashExecutionResult, InvalidArgumentError | UnavailableError>;
	}
>()("aichat/chat/ChatSandbox") {
	static readonly layer = Layer.effect(
		ChatSandbox,
		Effect.gen(function* () {
			const env = yield* CloudflareEnv;
			const ctx = yield* WorkerExecutionContext;

			const runBash = Effect.fn("ChatSandbox.runBash")(function* (
				request: BashExecutionRequest,
			): Effect.fn.Return<BashExecutionResult, InvalidArgumentError | UnavailableError> {
				let combinedSignal: AbortSignal | undefined = request.abortSignal;
				return yield* Effect.tryPromise({
					try: (effectSignal) => {
						combinedSignal = request.abortSignal
							? AbortSignal.any([effectSignal, request.abortSignal])
							: effectSignal;
						return executeBashCommand(env, ctx, request, combinedSignal);
					},
					catch: (error): SandboxFailure => classifySandboxError(error, combinedSignal),
				}).pipe(
					Effect.catchTags({
						SandboxInvalidArgumentError: (error) =>
							Effect.fail(new InvalidArgumentError({ message: error.message })),
						SandboxAbortedError: () =>
							Effect.fail(new UnavailableError({ message: "command aborted" })),
						SandboxWaitTimeoutError: () =>
							Effect.succeed({
								exitCode: null,
								stdout: "",
								stderr: `command timed out after ${request.timeoutMs}ms`,
								timedOut: true,
								truncated: false,
							}),
						SandboxExecError: (error) =>
							Effect.logError("chat_sandbox_exec_failed").pipe(
								Effect.annotateLogs({
									uid: request.uid,
									chatId: request.chatId,
									error: error.detail,
								}),
								Effect.andThen(
									Effect.fail(new UnavailableError({ message: "sandbox execution failed" })),
								),
							),
					}),
				);
			});

			return ChatSandbox.of({ runBash });
		}),
	);
}
