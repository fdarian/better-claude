import { defineConfig } from "tsdown";

// Claude Code refuses hook imports from outside the plugin folder, so
// @repo/skills, effect and soml-lang are bundled in.
export default defineConfig({
	entry: { register: "hooks/register.tsx" },
	outDir: "hooks/dist",
	format: "esm",
	platform: "neutral",
	dts: false,
	clean: true,
	deps: {
		neverBundle: ["claude-code"],
		alwaysBundle: ["@repo/skills", "effect", "soml-lang"],
	},
});
