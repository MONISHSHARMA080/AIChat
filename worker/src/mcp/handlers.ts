import { Effect, Schema } from "effect";
import type { AuthUser } from "../auth/firebase.ts";
import { parseJsonBody } from "../platform/http.ts";
import {
	mcpAuthHeaderSchema,
	McpRepository,
	mcpServerUrlSchema,
	mcpTransportSchema,
	type McpTransport,
} from "./repository.ts";

const createMcpServerBodySchema = Schema.Struct({
	name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
	url: mcpServerUrlSchema,
	transport: mcpTransportSchema.pipe(
		Schema.withDecodingDefault(Effect.succeed<McpTransport>("auto")),
	),
	authHeader: mcpAuthHeaderSchema.pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});

const toggleMcpServerBodySchema = Schema.Struct({
	id: Schema.Trim.check(Schema.isMinLength(1)),
	enabled: Schema.Boolean,
});

const deleteMcpServerBodySchema = Schema.Struct({
	id: Schema.Trim.check(Schema.isMinLength(1)),
});

export const handleListMcpServersRequest = Effect.fn("handleListMcpServersRequest")(function* (
	user: AuthUser,
) {
	const mcp = yield* McpRepository;
	const servers = yield* mcp.listServers(user.uid);
	return Response.json({ servers });
});

export const handleCreateMcpServerRequest = Effect.fn("handleCreateMcpServerRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	const mcp = yield* McpRepository;
	const body = yield* parseJsonBody(request, createMcpServerBodySchema);
	const server = yield* mcp.createServer({ userId: user.uid, ...body });
	return Response.json({ server }, { status: 201 });
});

export const handleToggleMcpServerRequest = Effect.fn("handleToggleMcpServerRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	const mcp = yield* McpRepository;
	const body = yield* parseJsonBody(request, toggleMcpServerBodySchema);
	const server = yield* mcp.toggleServer(user.uid, body.id, body.enabled);
	return Response.json({ server });
});

export const handleDeleteMcpServerRequest = Effect.fn("handleDeleteMcpServerRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	const mcp = yield* McpRepository;
	const body = yield* parseJsonBody(request, deleteMcpServerBodySchema);
	yield* mcp.deleteServer(user.uid, body.id);
	return Response.json({ deleted: true });
});
