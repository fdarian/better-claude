declare module "claude-code" {
	interface PluginState {
		"skill-mention": {
			typedSkills: string[];
			notedSkills: string[];
			skillTurn: {
				model?: string;
				effort?: "low" | "medium" | "high" | "xhigh" | "max";
			};
		};
	}
}
