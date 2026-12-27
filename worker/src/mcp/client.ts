import {
	Client,
	SSEClientTransport,
	StreamableHTTPClientTransport,
	type Tool as McpTool,
} from "@modelcontextprotocol/client";
import { jsonSchema, tool, type JSONSchema7, type ToolSet } from "ai";
import { Effect, Option, Predicate, Schema } from "effect";
import { errorMessage } from "../platform/errors.ts";
import {
	mcpAuthHeaderSchema,
	McpRepository,
	validateMcpServerUrl,
	type McpServerConfig,
} from "./repository.ts";

const MCP_CONNECT_TIMEOUT_MS = 8_000;
const MAX_MCP_TOOLS_PER_TURN = 64;
const MAX_TOOL_NAME_CHARS = 64;
const MAX_TOOL_SEGMENT_CHARS = 44;

const decodeMcpAuthHeader = Schema.decodeUnknownEffect(mcpAuthHeaderSchema);

export interface TurnMcpTools {
	readonly tools: ToolSet;
	readonly close: () => Promise<void>;
}

interface ConnectedMcpServer {
	readonly server: McpServerConfig;
	readonly client: Client;
	readonly tools: readonly McpTool[];
}

function hashHex(value: string, length: number): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b9;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		h1 = Math.imul(h1 ^ code, 0x01000193);
		h2 = Math.imul(h2 ^ code, 0x85ebca6b);
	}
	const combined = `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
	return combined.slice(0, length);
}

function sanitizeToolSegment(raw: string, maxLength: number): string {
	let result = "";
	for (let index = 0; index < raw.length && result.length < maxLength; index += 1) {
		const code = raw.charCodeAt(index);
		const isAlphaNum =
			(code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
		if (isAlphaNum || code === 95 || code === 45) {
			result += raw[index];
		} else if (result.length > 0 && !result.endsWith("_")) {
			result += "_";
		}
	}
	while (result.endsWith("_")) {
		result = result.slice(0, -1);
	}
	return result.length > 0 ? result : "tool";
}

export function buildMcpToolName(
	serverId: string,
	toolName: string,
	usedNames: Set<string>,
): string {
	const serverHash = hashHex(serverId, 8);
	const toolHash = hashHex(`${serverId}:${toolName}`, 6);
	const sanitized = sanitizeToolSegment(toolName, MAX_TOOL_SEGMENT_CHARS);
	const base = `mcp_${serverHash}_${sanitized}_${toolHash}`;
	if (!usedNames.has(base)) {
		usedNames.add(base);
		return base;
	}
	let suffix = 2;
	while (true) {
		const tag = `_${suffix}`;
		const candidate = `${base.slice(0, MAX_TOOL_NAME_CHARS - tag.length)}${tag}`;
		if (!usedNames.has(candidate)) {
			usedNames.add(candidate);
			return candidate;
		}
		suffix += 1;
	}
}

const jsonSchema7Schema = Schema.declare<JSONSchema7>(
	(value): value is JSONSchema7 =>
		Predicate.isObject(value) &&
		(value.type === undefined || typeof value.type === "string" || Array.isArray(value.type)),
);

const isJsonSchema7 = Schema.is(jsonSchema7Schema);

function extractMcpErrorText(content: unknown): string {
	if (!Array.isArray(content)) {
		return "MCP tool call failed";
	}
	for (const item of content) {
		if (Predicate.isObject(item) && item.type === "text" && typeof item.text === "string") {
			return item.text;
		}
	}
	return "MCP tool call failed";
}

async function connectWithMode(
	url: URL,
	mode: "streamable-http" | "sse",
	requestInit: RequestInit,
	noRedirectFetch: typeof fetch,
	signal: AbortSignal,
): Promise<{ client: Client; tools: McpTool[] }> {
	const client = new Client({ name: "aichat-worker", version: "1.0.0" });
	const transport =
		mode === "streamable-http"
			? new StreamableHTTPClientTransport(url, { requestInit, fetch: noRedirectFetch })
			: new SSEClientTransport(url, { requestInit, fetch: noRedirectFetch });
	try {
		await client.connect(transport, { signal });
		const listed = await client.listTools(undefined, { signal });
		return { client, tools: listed.tools };
	} catch (error) {
		await client.close().catch(() => {});
		throw error;
	}
}

async function connectServerWithFallback(
	server: McpServerConfig,
	validatedUrl: string,
	authHeader: string | null,
	signal: AbortSignal,
): Promise<ConnectedMcpServer> {
	const url = new URL(validatedUrl);
	const requestInit: RequestInit = authHeader
		? { redirect: "error", headers: { Authorization: authHeader } }
		: { redirect: "error" };
	const noRedirectFetch: typeof fetch = (input, init) =>
		fetch(input, { ...init, redirect: "error" });

	if (server.transport === "sse") {
		const connected = await connectWithMode(url, "sse", requestInit, noRedirectFetch, signal);
		return { server, ...connected };
	}
	try {
		const connected = await connectWithMode(
			url,
			"streamable-http",
			requestInit,
			noRedirectFetch,
			signal,
		);
		return { server, ...connected };
	} catch (streamableError) {
		if (server.transport !== "auto" || signal.aborted) {
			throw streamableError;
		}
		const connected = await connectWithMode(url, "sse", requestInit, noRedirectFetch, signal);
		return { server, ...connected };
	}
}

const connectSingleServer = Effect.fn("McpClient.connectServer")(function* (
	uid: string,
	server: McpServerConfig,
	openedClients: Client[],
) {
	const validatedUrl = yield* validateMcpServerUrl(server.url).pipe(
		Effect.catch((error) =>
			Effect.logWarning("mcp_server_invalid_url").pipe(
				Effect.annotateLogs({ uid, serverId: server.id, name: server.name, error: error.message }),
				Effect.as(null),
			),
		),
	);
	if (validatedUrl === null) {
		return null;
	}
	const authHeaderOption = yield* decodeMcpAuthHeader(server.authHeader).pipe(
		Effect.asSome,
		Effect.catch(() =>
			Effect.logWarning("mcp_server_invalid_auth_header").pipe(
				Effect.annotateLogs({ uid, serverId: server.id, name: server.name }),
				Effect.as(Option.none<string | null>()),
			),
		),
	);
	if (Option.isNone(authHeaderOption)) {
		return null;
	}
	const authHeader = authHeaderOption.value;
	return yield* Effect.tryPromise({
		try: async (fiberSignal) => {
			const signal = AbortSignal.any([fiberSignal, AbortSignal.timeout(MCP_CONNECT_TIMEOUT_MS)]);
			const connected = await connectServerWithFallback(server, validatedUrl, authHeader, signal);
			openedClients.push(connected.client);
			return connected;
		},
		catch: errorMessage,
	}).pipe(
		Effect.catch((error) =>
			Effect.logWarning("mcp_server_connect_failed").pipe(
				Effect.annotateLogs({ uid, serverId: server.id, name: server.name, error }),
				Effect.as(null),
			),
		),
	);
});

function buildTurnToolSet(connections: readonly ConnectedMcpServer[]): ToolSet {
	const tools: ToolSet = {};
	const usedNames = new Set<string>();
	let count = 0;

	for (const connection of connections) {
		for (const mcpTool of connection.tools) {
			if (count >= MAX_MCP_TOOLS_PER_TURN) {
				return tools;
			}
			const key = buildMcpToolName(connection.server.id, mcpTool.name, usedNames);
			const toolTitle = mcpTool.title ?? mcpTool.annotations?.title;
			const rawSchema: JSONSchema7 = isJsonSchema7(mcpTool.inputSchema)
				? mcpTool.inputSchema.type === undefined
					? { ...mcpTool.inputSchema, type: "object" }
					: mcpTool.inputSchema
				: { type: "object", properties: {} };
			const inputSchema = jsonSchema<Record<string, unknown>>(rawSchema, {
				validate: (value) =>
					Predicate.isObject(value)
						? { success: true, value }
						: { success: false, error: new Error("Expected a JSON object") },
			});
			tools[key] = tool({
				description: mcpTool.description ?? toolTitle,
				metadata: {
					serverName: connection.server.name,
					toolName: mcpTool.name,
					...(toolTitle ? { title: toolTitle } : {}),
				},
				inputSchema,
				execute: async (input, { abortSignal }) => {
					const result = await connection.client.callTool(
						{ name: mcpTool.name, arguments: input },
						{ signal: abortSignal },
					);
					if (result.isError) {
						throw new Error(extractMcpErrorText(result.content));
					}
					return result;
				},
			});
			count += 1;
		}
	}
	return tools;
}

export const loadTurnMcpTools = Effect.fn("McpClient.loadTurnMcpTools")(function* (
	uid: string,
): Effect.fn.Return<TurnMcpTools, never, McpRepository> {
	const enabledServers = yield* McpRepository.use((mcp) => mcp.listEnabledConfigs(uid)).pipe(
		Effect.catch((error) =>
			Effect.logWarning("mcp_servers_load_failed").pipe(
				Effect.annotateLogs({ uid, error: error.message }),
				Effect.as<McpServerConfig[]>([]),
			),
		),
	);
	if (enabledServers.length === 0) {
		return { tools: {}, close: async () => {} };
	}

	const openedClients: Client[] = [];
	let closed = false;
	const close = async () => {
		if (closed) {
			return;
		}
		closed = true;
		await Promise.allSettled(openedClients.map((client) => client.close()));
	};

	const results = yield* Effect.forEach(
		enabledServers,
		(server) => connectSingleServer(uid, server, openedClients),
		{ concurrency: "unbounded" },
	).pipe(Effect.onInterrupt(() => Effect.promise(close)));

	const connected = results.filter(Predicate.isNotNull);
	return {
		tools: buildTurnToolSet(connected),
		close,
	};
});
