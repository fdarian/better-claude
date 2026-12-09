import { expect, test } from "bun:test";
import {
	classifyModel,
	frontmatterValue,
	resolveEffort,
} from "../hooks/subagent-effort";

test("classifies ids and aliases by substring", () => {
	expect(classifyModel("claude-sonnet-5-5")).toBe("sonnet");
	expect(classifyModel("opus")).toBe("opus");
	expect(classifyModel("Claude-Haiku-4")).toBe("haiku");
	expect(classifyModel("gpt-6")).toBeUndefined();
});

test("resolves the enabled override for the model's family", () => {
	const config = {
		opus: { enabled: true, effort: "max" },
		sonnet: { enabled: false, effort: "low" },
	} as const;
	expect(resolveEffort("claude-opus-5", config)).toBe("max");
	expect(resolveEffort("claude-sonnet-5-5", config)).toBeUndefined();
	expect(resolveEffort("claude-haiku-5", config)).toBeUndefined();
	expect(resolveEffort("gpt-6", config)).toBeUndefined();
});

test("reads a frontmatter key, ignoring the body", () => {
	const content = '---\nname: "browser"\neffort: medium\n---\neffort: high';
	expect(frontmatterValue(content, "name")).toBe("browser");
	expect(frontmatterValue(content, "effort")).toBe("medium");
	expect(
		frontmatterValue("---\nname: x\n---\neffort: high", "effort"),
	).toBeUndefined();
	expect(frontmatterValue("effort: high", "effort")).toBeUndefined();
});
