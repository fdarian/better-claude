import {
	type Effort,
	FAMILIES,
	type Family,
	type SubagentEffortConfig,
} from "./config";

export function classifyModel(model: string): Family | undefined {
	const lowered = model.toLowerCase();
	return FAMILIES.find((family) => lowered.includes(family));
}

export function resolveEffort(
	model: string,
	config: SubagentEffortConfig,
): Effort | undefined {
	const family = classifyModel(model);
	if (family === undefined) return undefined;
	const override = config[family];
	return override?.enabled === true ? override.effort : undefined;
}

export function frontmatterValue(
	content: string,
	key: string,
): string | undefined {
	const lines = content.replace(/^﻿/, "").split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return undefined;
	for (const line of lines.slice(1)) {
		if (line.trim() === "---") return undefined;
		const match = new RegExp(`^${key}\\s*:\\s*(.*?)\\s*$`).exec(line);
		if (match?.[1] !== undefined)
			return match[1].replace(/^(["'])(.*)\1$/, "$2");
	}
	return undefined;
}
