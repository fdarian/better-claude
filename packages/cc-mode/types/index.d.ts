export type CcModeInjection = {
	uuid: string;
	skills: string[];
	/** Optional: injections recorded before system prompts were listed lack it. */
	system?: string[];
};

export type CcModePending = { skills: string[]; system: string[] };

declare module "claude-code" {
	interface PluginState {
		"cc-mode": {
			/** `pending`: the skills are gone; `restored`: they are back, only the notice is due. */
			compacted: "pending" | "restored" | null;
			injections: CcModeInjection[];
			pending: CcModePending | null;
		};
	}
}
