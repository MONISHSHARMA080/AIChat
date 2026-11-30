import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflare()],
	fmt: { useTabs: true },
	lint: {
		options: { typeAware: true, typeCheck: true },
		jsPlugins: ["./lint-rules.mjs"],
		rules: {
			"typescript/no-deprecated": "error",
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
				files: ["src/logger.ts"],
				rules: {
					"no-console": "off",
				},
			},
			{
				files: ["src/repositories/**/*.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/handlers/*", "**/agents/*"],
									message:
										"Repositories must not import handlers or agents. Pass data into repositories from upper layers.",
								},
							],
						},
					],
				},
			},
			{
				files: ["src/services/**/*.ts", "src/agents/**/*.ts", "src/middleware/**/*.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/handlers/*"],
									message: "Do not import HTTP handlers outside src/index.ts.",
								},
							],
						},
					],
				},
			},
			{
				files: ["src/types/**/*.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/handlers/*", "**/services/*", "**/repositories/*", "**/agents/*"],
									message: "Types must stay leaf modules with no imports from runtime layers.",
								},
							],
						},
					],
				},
			},
		],
	},
});
