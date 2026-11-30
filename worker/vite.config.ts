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
			"no-unused-vars": "error",
			"max-depth": ["error", 4],
			complexity: ["error", 20],
			"aichat/no-comments": "error",
			"aichat/no-regex": "error",
			"aichat/no-trivial-single-use-helper": "error",
		},
		overrides: [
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
				files: ["src/services/**/*.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/handlers/*"],
									message: "Services must not import handlers. Keep HTTP routing in src/handlers/.",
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
