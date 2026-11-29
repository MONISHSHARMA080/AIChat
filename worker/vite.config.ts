import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflare()],
	fmt: { useTabs: true },
	lint: {
		options: { typeAware: true, typeCheck: true },
		rules: {
			"typescript/no-deprecated": "error",
			"typescript/no-floating-promises": "error",
			"typescript/no-explicit-any": "error",
			"no-unused-vars": "error",
			"max-depth": ["error", 4],
			complexity: ["error", 20],
		},
	},
});
