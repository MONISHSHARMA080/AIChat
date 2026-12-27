import { Context, DateTime, Effect, Layer, Schema, SchemaTransformation } from "effect";
import { D1 } from "../platform/d1.ts";
import {
	errorMessage,
	InternalError,
	InvalidArgumentError,
	NotFoundError,
} from "../platform/errors.ts";

const MAX_MCP_SERVERS_PER_USER = 20;
const MAX_MCP_URL_CHARS = 512;
const MAX_AUTH_HEADER_CHARS = 2048;

const MCP_SERVER_COLUMNS =
	"id, userId, name, url, transport, authHeader, enabled, createdAt, updatedAt";

const INSERT_MCP_SERVER_SQL = `INSERT INTO mcp_servers (${MCP_SERVER_COLUMNS}) SELECT ?, ?, ?, ?, ?, ?, 1, ?, ? WHERE (SELECT COUNT(*) FROM mcp_servers WHERE userId = ?) < ? RETURNING ${MCP_SERVER_COLUMNS}`;

const BLOCKED_HOSTNAMES = new Set([
	"localhost",
	"0.0.0.0",
	"[::]",
	"metadata.google.internal",
	"metadata.goog",
	"instance-data",
]);

export const mcpTransportSchema = Schema.Literals(["auto", "streamable-http", "sse"]);

export type McpTransport = (typeof mcpTransportSchema)["Type"];

export interface McpServerDto {
	id: string;
	name: string;
	url: string;
	transport: McpTransport;
	hasAuthHeader: boolean;
	enabled: boolean;
	createdAt: number;
	updatedAt: number;
}

export interface McpServerConfig {
	id: string;
	name: string;
	url: string;
	transport: McpTransport;
	authHeader: string | null;
}

export interface CreateMcpServerInput {
	userId: string;
	name: string;
	url: string;
	transport: McpTransport;
	authHeader: string | null;
}

interface McpServerRow {
	id: string;
	userId: string;
	name: string;
	url: string;
	transport: McpTransport;
	authHeader: string | null;
	enabled: number;
	createdAt: number;
	updatedAt: number;
}

function toMcpServerDto(row: McpServerRow): McpServerDto {
	return {
		id: row.id,
		name: row.name,
		url: row.url,
		transport: row.transport,
		hasAuthHeader: row.authHeader !== null && row.authHeader.length > 0,
		enabled: row.enabled === 1,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

function parseIpv4Octets(hostname: string): [number, number, number, number] | null {
	const parts = hostname.split(".");
	if (parts.length !== 4) {
		return null;
	}
	const octets: number[] = [];
	for (const part of parts) {
		if (part.length === 0 || part.length > 3) {
			return null;
		}
		for (let index = 0; index < part.length; index += 1) {
			const code = part.charCodeAt(index);
			if (code < 48 || code > 57) {
				return null;
			}
		}
		const value = Number(part);
		if (value > 255) {
			return null;
		}
		octets.push(value);
	}
	return [octets[0] ?? 0, octets[1] ?? 0, octets[2] ?? 0, octets[3] ?? 0];
}

function isPrivateIpv4([a, b, c]: [number, number, number, number]): boolean {
	if (a === 0 || a === 10 || a === 127 || a >= 224) {
		return true;
	}
	if (a === 100 && b >= 64 && b <= 127) {
		return true;
	}
	if (a === 169 && b === 254) {
		return true;
	}
	if (a === 172 && b >= 16 && b <= 31) {
		return true;
	}
	if (a === 192 && b === 0 && c === 0) {
		return true;
	}
	if (a === 192 && b === 168) {
		return true;
	}
	return a === 198 && (b === 18 || b === 19);
}

function parseHex16(part: string): number | null {
	if (part.length === 0 || part.length > 4) {
		return null;
	}
	let value = 0;
	for (let index = 0; index < part.length; index += 1) {
		const code = part.charCodeAt(index);
		const digit =
			code >= 48 && code <= 57
				? code - 48
				: code >= 97 && code <= 102
					? code - 87
					: code >= 65 && code <= 70
						? code - 55
						: -1;
		if (digit < 0) {
			return null;
		}
		value = (value << 4) | digit;
	}
	return value;
}

function parseIpv6SegmentList(
	tokens: readonly string[],
	allowTrailingIpv4: boolean,
): number[] | null {
	const result: number[] = [];
	for (let index = 0; index < tokens.length; index += 1) {
		const token = tokens[index] ?? "";
		const isLast = index === tokens.length - 1;
		if (isLast && allowTrailingIpv4 && token.includes(".")) {
			const octets = parseIpv4Octets(token);
			if (octets === null) {
				return null;
			}
			result.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
			continue;
		}
		const parsed = parseHex16(token);
		if (parsed === null) {
			return null;
		}
		result.push(parsed);
	}
	return result;
}

function parseIpv6Hextets(address: string): number[] | null {
	if (address.length === 0 || address.includes("%")) {
		return null;
	}
	const halves = address.split("::");
	if (halves.length > 2) {
		return null;
	}
	const leftPart = halves[0] ?? "";
	const rightPart = halves[1] ?? "";
	const hasCompression = halves.length === 2;
	const leftTokens = leftPart.length === 0 ? [] : leftPart.split(":");
	const rightTokens = hasCompression && rightPart.length > 0 ? rightPart.split(":") : [];
	const left = parseIpv6SegmentList(leftTokens, !hasCompression);
	const right = parseIpv6SegmentList(rightTokens, hasCompression);
	if (left === null || right === null) {
		return null;
	}
	if (!hasCompression) {
		return left.length === 8 ? left : null;
	}
	const missing = 8 - left.length - right.length;
	if (missing < 1) {
		return null;
	}
	return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function isBlockedIpv6(address: string): boolean {
	const hextets = parseIpv6Hextets(address);
	if (hextets === null) {
		return true;
	}
	const [h0, h1, , , , h5, h6, h7] = hextets;
	const prefixZero = hextets.slice(0, 5).every((value) => value === 0);
	if (prefixZero && h5 === 0 && h6 === 0 && h7 <= 1) {
		return true;
	}
	if (
		(h0 & 0xfe00) === 0xfc00 ||
		(h0 & 0xffc0) === 0xfe80 ||
		(h0 & 0xffc0) === 0xfec0 ||
		(h0 & 0xff00) === 0xff00
	) {
		return true;
	}
	const isIpv4Mapped = prefixZero && h5 === 0xffff;
	const isNat64 =
		h0 === 0x0064 && h1 === 0xff9b && hextets.slice(2, 6).every((value) => value === 0);
	if (isIpv4Mapped || isNat64) {
		return isPrivateIpv4([(h6 >> 8) & 255, h6 & 255, (h7 >> 8) & 255, h7 & 255]);
	}
	return false;
}

function parseValidMcpServerUrl(raw: string): string | null {
	const trimmed = raw.trim();
	if (trimmed.length === 0 || trimmed.length > MAX_MCP_URL_CHARS) {
		return null;
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:" || parsed.username.length > 0 || parsed.password.length > 0) {
		return null;
	}
	let hostname = parsed.hostname.toLowerCase();
	while (hostname.endsWith(".")) {
		hostname = hostname.slice(0, -1);
	}
	if (hostname.length === 0 || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost")) {
		return null;
	}
	const ipv4 = parseIpv4Octets(hostname);
	if (ipv4 !== null && isPrivateIpv4(ipv4)) {
		return null;
	}
	if (hostname.startsWith("[") && hostname.endsWith("]") && isBlockedIpv6(hostname.slice(1, -1))) {
		return null;
	}
	return parsed.href.length <= MAX_MCP_URL_CHARS ? parsed.href : null;
}

function isValidHttpHeaderValue(raw: string): boolean {
	for (let index = 0; index < raw.length; index += 1) {
		const code = raw.charCodeAt(index);
		if (code !== 0x09 && (code < 0x20 || code > 0x7e)) {
			return false;
		}
	}
	return raw.trim().length <= MAX_AUTH_HEADER_CHARS;
}

export const mcpServerUrlSchema = Schema.Trim.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(MAX_MCP_URL_CHARS),
	Schema.makeFilter((value) => parseValidMcpServerUrl(value) !== null, {
		title: "mcpServerUrl",
		description: "must be a public https URL without credentials or private/internal hosts",
	}),
).pipe(
	Schema.decodeTo(
		Schema.String,
		SchemaTransformation.transform({
			decode: (value) => parseValidMcpServerUrl(value) ?? value,
			encode: (value) => value,
		}),
	),
);

export const mcpAuthHeaderSchema = Schema.NullOr(
	Schema.String.check(
		Schema.makeFilter(isValidHttpHeaderValue, {
			title: "mcpAuthHeader",
			description: "auth header must contain only printable ASCII characters or tabs",
		}),
	),
).pipe(
	Schema.decodeTo(
		Schema.NullOr(Schema.String),
		SchemaTransformation.transform({
			decode: (value) => {
				if (value === null) {
					return null;
				}
				const trimmed = value.trim();
				return trimmed.length > 0 ? trimmed : null;
			},
			encode: (value) => value,
		}),
	),
);

const decodeMcpServerUrl = Schema.decodeUnknownEffect(mcpServerUrlSchema);
const decodeMcpAuthHeader = Schema.decodeUnknownEffect(mcpAuthHeaderSchema);

export const validateMcpServerUrl = Effect.fnUntraced(function* (
	raw: string,
): Effect.fn.Return<string, InvalidArgumentError> {
	return yield* decodeMcpServerUrl(raw).pipe(
		Effect.mapError(() => new InvalidArgumentError({ message: "invalid mcp server url" })),
	);
});

function makeCreateServer(d1: D1["Service"]) {
	return Effect.fn("McpRepository.createServer")(function* (input: CreateMcpServerInput) {
		const normalizedUrl = yield* validateMcpServerUrl(input.url);
		const authHeader = yield* decodeMcpAuthHeader(input.authHeader).pipe(
			Effect.mapError(() => new InvalidArgumentError({ message: "invalid auth header" })),
		);
		const id = `mcp_${crypto.randomUUID()}`;
		const now = DateTime.toEpochMillis(yield* DateTime.now);
		const row = yield* Effect.tryPromise({
			try: () =>
				d1
					.prepare(INSERT_MCP_SERVER_SQL)
					.bind(
						id,
						input.userId,
						input.name,
						normalizedUrl,
						input.transport,
						authHeader,
						now,
						now,
						input.userId,
						MAX_MCP_SERVERS_PER_USER,
					)
					.first<McpServerRow>(),
			catch: errorMessage,
		}).pipe(
			Effect.catch((error): Effect.Effect<never, InvalidArgumentError | InternalError> => {
				if (error.includes("UNIQUE constraint failed")) {
					return Effect.fail(
						new InvalidArgumentError({ message: "MCP server with this URL already exists" }),
					);
				}
				return Effect.logError("d1_query_failed").pipe(
					Effect.annotateLogs({ operation: "createMcpServer", error }),
					Effect.andThen(Effect.fail(new InternalError({ message: "failed to save mcp server" }))),
				);
			}),
		);
		if (!row) {
			return yield* new InvalidArgumentError({
				message: `maximum of ${MAX_MCP_SERVERS_PER_USER} mcp servers reached`,
			});
		}
		return toMcpServerDto(row);
	});
}

export class McpRepository extends Context.Service<
	McpRepository,
	{
		readonly listServers: (userId: string) => Effect.Effect<McpServerDto[], InternalError>;
		readonly listEnabledConfigs: (
			userId: string,
		) => Effect.Effect<McpServerConfig[], InternalError>;
		readonly createServer: (
			input: CreateMcpServerInput,
		) => Effect.Effect<McpServerDto, InvalidArgumentError | InternalError>;
		readonly toggleServer: (
			userId: string,
			id: string,
			enabled: boolean,
		) => Effect.Effect<McpServerDto, NotFoundError | InternalError>;
		readonly deleteServer: (
			userId: string,
			id: string,
		) => Effect.Effect<void, NotFoundError | InternalError>;
	}
>()("aichat/mcp/McpRepository") {
	static readonly layer = Layer.effect(
		McpRepository,
		Effect.gen(function* () {
			const d1 = yield* D1;

			const listServers = Effect.fn("McpRepository.listServers")(function* (userId: string) {
				const result = yield* d1.run("listMcpServers", (db) =>
					db
						.prepare(
							`SELECT ${MCP_SERVER_COLUMNS} FROM mcp_servers WHERE userId = ? ORDER BY createdAt DESC`,
						)
						.bind(userId)
						.all<McpServerRow>(),
				);
				return result.results.map(toMcpServerDto);
			});

			const listEnabledConfigs = Effect.fn("McpRepository.listEnabledConfigs")(function* (
				userId: string,
			) {
				const result = yield* d1.run("listEnabledMcpServers", (db) =>
					db
						.prepare(
							"SELECT id, name, url, transport, authHeader FROM mcp_servers WHERE userId = ? AND enabled = 1 ORDER BY createdAt ASC",
						)
						.bind(userId)
						.all<McpServerConfig>(),
				);
				return result.results;
			});

			const toggleServer = Effect.fn("McpRepository.toggleServer")(function* (
				userId: string,
				id: string,
				enabled: boolean,
			) {
				const now = DateTime.toEpochMillis(yield* DateTime.now);
				const row = yield* d1.run("toggleMcpServer", (db) =>
					db
						.prepare(
							`UPDATE mcp_servers SET enabled = ?, updatedAt = ? WHERE id = ? AND userId = ? RETURNING ${MCP_SERVER_COLUMNS}`,
						)
						.bind(enabled ? 1 : 0, now, id, userId)
						.first<McpServerRow>(),
				);
				if (!row) {
					return yield* new NotFoundError({ message: "mcp server not found" });
				}
				return toMcpServerDto(row);
			});

			const deleteServer = Effect.fn("McpRepository.deleteServer")(function* (
				userId: string,
				id: string,
			) {
				const result = yield* d1.run("deleteMcpServer", (db) =>
					db.prepare("DELETE FROM mcp_servers WHERE id = ? AND userId = ?").bind(id, userId).run(),
				);
				if ((result.meta.changes ?? 0) === 0) {
					return yield* new NotFoundError({ message: "mcp server not found" });
				}
			});

			return McpRepository.of({
				listServers,
				listEnabledConfigs,
				createServer: makeCreateServer(d1),
				toggleServer,
				deleteServer,
			});
		}),
	);
}
