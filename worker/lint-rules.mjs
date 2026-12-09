const DECLARATION_PARENTS = new Set([
	"FunctionDeclaration",
	"VariableDeclarator",
	"ClassDeclaration",
	"TSTypeAliasDeclaration",
	"TSInterfaceDeclaration",
]);

const KEY_PARENTS = new Set([
	"Property",
	"MethodDefinition",
	"PropertyDefinition",
	"TSPropertySignature",
	"TSMethodSignature",
]);

const IMPORT_PARENTS = new Set([
	"ImportSpecifier",
	"ImportDefaultSpecifier",
	"ImportNamespaceSpecifier",
]);

const SKIPPED_KEYS = new Set(["parent", "loc", "range", "start", "end"]);

const MAX_TRIVIAL_HELPER_LINES = 8;

function isReferenceIdentifier(parent, key) {
	if (!parent) return true;
	if (key === "id" && DECLARATION_PARENTS.has(parent.type)) return false;
	if (key === "params") return false;
	if (IMPORT_PARENTS.has(parent.type)) return false;
	if (!parent.computed && key === "property" && parent.type === "MemberExpression") return false;
	if (!parent.computed && key === "key" && KEY_PARENTS.has(parent.type)) return false;
	return true;
}

function collectIdentifierUsages(root, targetNames) {
	const counts = new Map(targetNames.map((name) => [name, 0]));
	const stack = [{ node: root, parent: null, key: null }];
	while (stack.length > 0) {
		const { node, parent, key } = stack.pop();
		if (!node || typeof node !== "object") continue;
		if (Array.isArray(node)) {
			for (const item of node) stack.push({ node: item, parent, key });
			continue;
		}
		if (typeof node.type !== "string") continue;
		if (node.type === "Identifier" && counts.has(node.name)) {
			if (isReferenceIdentifier(parent, key)) {
				counts.set(node.name, counts.get(node.name) + 1);
			}
			continue;
		}
		for (const [childKey, value] of Object.entries(node)) {
			if (!SKIPPED_KEYS.has(childKey) && value && typeof value === "object") {
				stack.push({ node: value, parent: node, key: childKey });
			}
		}
	}
	return counts;
}

const plugin = {
	meta: {
		name: "aichat",
	},
	rules: {
		"no-comments": {
			create(context) {
				return {
					Program() {
						for (const comment of context.sourceCode.getAllComments()) {
							context.report({
								loc: comment.loc,
								message:
									"Comments are forbidden. Make the code self-explanatory or encode invariants in types or lint rules.",
							});
						}
					},
				};
			},
		},
		"no-regex": {
			create(context) {
				const message =
					"Avoid regex. Use String methods (startsWith, endsWith, includes, split) or Effect schemas instead.";
				return {
					Literal(node) {
						if (node.regex) context.report({ node, message });
					},
					NewExpression(node) {
						if (node.callee.type === "Identifier" && node.callee.name === "RegExp") {
							context.report({ node, message });
						}
					},
					CallExpression(node) {
						if (node.callee.type === "Identifier" && node.callee.name === "RegExp") {
							context.report({ node, message });
						}
					},
				};
			},
		},
		"no-trivial-single-use-helper": {
			create(context) {
				return {
					Program(program) {
						const candidates = [];
						for (const statement of program.body) {
							if (statement.type === "FunctionDeclaration" && statement.id?.name) {
								candidates.push({
									name: statement.id.name,
									node: statement.id,
									loc: statement.loc,
								});
							} else if (statement.type === "VariableDeclaration") {
								for (const declarator of statement.declarations) {
									const initType = declarator.init?.type;
									if (
										declarator.id?.type === "Identifier" &&
										(initType === "ArrowFunctionExpression" || initType === "FunctionExpression")
									) {
										candidates.push({
											name: declarator.id.name,
											node: declarator.id,
											loc: declarator.loc,
										});
									}
								}
							}
						}
						if (candidates.length === 0) return;
						const counts = collectIdentifierUsages(
							program,
							candidates.map((entry) => entry.name),
						);
						for (const entry of candidates) {
							const lineCount = entry.loc.end.line - entry.loc.start.line + 1;
							if (counts.get(entry.name) === 1 && lineCount <= MAX_TRIVIAL_HELPER_LINES) {
								context.report({
									node: entry.node,
									message: `Inline trivial single-use helper '${entry.name}' (${lineCount} lines). Abstract a function only when reused or isolating a complex flow (>${MAX_TRIVIAL_HELPER_LINES} lines).`,
								});
							}
						}
					},
				};
			},
		},
	},
};

export default plugin;
