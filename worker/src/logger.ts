export function logEvent(
	level: "warn" | "error",
	event: string,
	fields: Record<string, unknown> = {},
): void {
	console[level](JSON.stringify({ event, ...fields }));
}
