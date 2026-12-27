import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflare()],
	fmt: { useTabs: true },
	lint: {
		options: { typeAware: true, typeCheck: true },
		jsPlugins: ["./lint-rules.mjs"],
		rules: {
			"typescript/no-deprecated": [
				"error",
				{
					allow: [
						{
							from: "package",
							name: "SSEClientTransport",
							package: "@modelcontextprotocol/client",
						},
					],
				},
			],
			"typescript/no-floating-promises": "error",
			"typescript/no-explicit-any": "error",
			"typescript/no-unsafe-type-assertion": "error",
			"typescript/no-non-null-assertion": "error",
			"typescript/no-misused-promises": "error",
			"typescript/only-throw-error": "error",
			"typescript/switch-exhaustiveness-check": "error",
			"no-unused-vars": "error",
			"no-console": "error",
			"no-empty": "error",
			"max-depth": ["error", 4],
			"max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
			complexity: ["error", 20],
			"aichat/no-comments": "error",
			"aichat/no-regex": "error",
			"aichat/no-trivial-single-use-helper": "error",
		},
		overrides: [
			{
				files: ["src/platform/**/*.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: [
										"../auth/*",
										"../billing/*",
										"../models/*",
										"../files/*",
										"../chat/*",
										"../mcp/*",
										"../index.ts",
									],
									message: "Platform modules must not import feature modules or src/index.ts.",
								},
							],
						},
					],
				},
			},
			{
				files: ["src/chat/repository.ts", "src/chat/sandbox.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: [
										"**/handlers.ts",
										"./agent.ts",
										"./tools.ts",
										"../index.ts",
										"../platform/runtime.ts",
									],
									message:
										"Chat repository and sandbox must not import handlers, tools, agent, runtime, or src/index.ts.",
								},
							],
						},
					],
				},
			},
			{
				files: [
					"src/auth/**/*.ts",
					"src/billing/**/*.ts",
					"src/models/**/*.ts",
					"src/files/storage.ts",
					"src/mcp/repository.ts",
					"src/mcp/client.ts",
				],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/handlers.ts", "../index.ts", "../platform/runtime.ts"],
									message:
										"Do not import HTTP handlers, runtime entrypoints, or src/index.ts from domain modules.",
								},
							],
						},
					],
				},
			},
			{
				files: ["src/chat/agent.ts", "src/chat/tools.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/handlers.ts", "../index.ts"],
									message: "Do not import HTTP handlers or src/index.ts from chat agent or tools.",
								},
							],
						},
					],
				},
			},
			{
				files: ["src/files/handlers.ts", "src/chat/handlers.ts", "src/mcp/handlers.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["../index.ts", "../platform/runtime.ts"],
									message: "Feature handlers must not import src/index.ts or platform/runtime.ts.",
								},
							],
						},
					],
				},
			},
		],
	},
});
