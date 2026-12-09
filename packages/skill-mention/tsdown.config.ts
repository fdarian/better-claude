import { defineConfig } from "tsdown";

// Claude Code refuses hook imports from outside the plugin folder, so
// @repo/skills is bundled in.
export default defineConfig({
	entry: { register: "hooks/register.ts" },
	outDir: "hooks/dist",
	format: "esm",
	platform: "neutral",
	dts: false,
	clean: true,
	deps: { neverBundle: ["claude-code"], alwaysBundle: ["@repo/skills"] },
});
