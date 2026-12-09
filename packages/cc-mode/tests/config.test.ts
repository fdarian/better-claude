import { describe, expect, test } from "bun:test";
import { decodeConfigFile } from "../hooks/config";

const path = "/home/.config/better-claude/config.soml";

const EMPTY = { inject: [], system: [], subagent: { effort: {} } };

/** SOML is a JSON superset, so the section is written as JSON. */
function decode(section: unknown) {
	return decodeConfigFile(path, JSON.stringify({ "cc-mode": section }));
}

describe("Config", () => {
	test("an empty section is an empty config", () => {
		expect(decode({})).toEqual(EMPTY);
	});
	test("a document without a cc-mode section is an empty config", () => {
		expect(decodeConfigFile(path, "other: { a: 1 }")).toEqual(EMPTY);
	});
	test("other top-level keys are ignored, even malformed for cc-mode", () => {
		expect(
			decodeConfigFile(
				path,
				`inject: "not for cc-mode"
other-plugin: { anything: [1, 2] }
cc-mode: { inject: [{ skill: "a" }] }
`,
			),
		).toEqual({ ...EMPTY, inject: [{ skill: "a" }] });
	});
	test("a document that is not an object throws", () => {
		expect(() => decodeConfigFile(path, "[1, 2]")).toThrow(path);
	});
	test("keeps only the fields a rule sets", () => {
		expect(
			decode({
				inject: [
					{ skill: "mode-thinker" },
					{ skill: "wiki:wiki", entrypoint: ["cli"], cwd: "~/.agents/wiki" },
					{ skill: "deep", model: ["opus"] },
				],
				subagent: {},
			}).inject,
		).toEqual([
			{ skill: "mode-thinker" },
			{ skill: "wiki:wiki", entrypoint: ["cli"], cwd: "~/.agents/wiki" },
			{ skill: "deep", model: ["opus"] },
		]);
	});
	test("parses file and shell system rules with their scope and noLog", () => {
		const system = [
			{ shell: "echo hi", name: "greeting", model: ["opus"], noLog: true },
			{ file: "/etc/prompt.md", name: "prompt", noLog: false },
			{
				file: "~/prompts/wiki.md",
				name: "wiki",
				entrypoint: ["cli"],
				cwd: "~/.agents/wiki",
			},
		];
		expect(decode({ system }).system).toEqual(system);
	});
	test("parses subagent effort entries, enabled or not", () => {
		const effort = {
			sonnet: { enabled: true, effort: "xhigh" },
			opus: { enabled: false, effort: "max" },
		} as const;
		expect(decode({ subagent: { effort } }).subagent.effort).toEqual(effort);
	});
	test("rejects wrong types at every consumed key", () => {
		for (const config of [
			null,
			[],
			{ inject: {} },
			{ inject: [null] },
			{ inject: [{}] },
			{ inject: [{ skill: "" }] },
			{ inject: [{ skill: "a", entrypoint: "cli" }] },
			{ inject: [{ skill: "a", entrypoint: [1] }] },
			{ inject: [{ skill: "a", cwd: "" }] },
			{ inject: [{ skill: "a", model: "opus" }] },
			{ inject: [{ skill: "a", model: [1] }] },
			{ inject: [{ skill: "a", model: [""] }] },
			{ system: {} },
			{ system: [null] },
			{ system: [{}] },
			{ system: [{ file: "/a.md" }] },
			{ system: [{ file: "/a.md", name: "" }] },
			{ system: [{ file: "/a.md", name: 1 }] },
			{ system: [{ file: "", name: "a" }] },
			{ system: [{ file: "relative.md", name: "a" }] },
			{ system: [{ file: "~other/x.md", name: "a" }] },
			{ system: [{ file: "/a.md", name: "a", noLog: "yes" }] },
			{ system: [{ shell: "", name: "a" }] },
			{ system: [{ shell: "echo" }] },
			{ system: [{ shell: "echo", name: "a", file: "/a.md" }] },
			{ subagent: [] },
			{ subagent: { effort: { opus: 1 } } },
			{ subagent: { effort: { opus: { enabled: "yes", effort: "low" } } } },
			{ subagent: { effort: { opus: { enabled: true, effort: "turbo" } } } },
		]) {
			expect(() => decode(config)).toThrow(path);
		}
	});
	test("rejects unknown keys at every level", () => {
		for (const config of [
			{ cc: {} },
			{ injects: [] },
			{ inject: [{ skill: "a", cwdd: "/x" }] },
			{ system: [{ shell: "echo", name: "a", cwdd: "/x" }] },
			{ system: [{ file: "/a.md", name: "a", extra: 1 }] },
			{ subagent: { efort: {} } },
			{ subagent: { effort: { gpt: { enabled: true, effort: "low" } } } },
			{
				subagent: { effort: { opus: { enabled: true, effort: "low", x: 1 } } },
			},
		]) {
			expect(() => decode(config)).toThrow(path);
		}
	});
	test("names the file when the text does not parse", () => {
		expect(() => decodeConfigFile(path, "cc-mode: {")).toThrow(path);
	});
	test("reads a SOML section with comments", () => {
		expect(
			decodeConfigFile(
				path,
				`# comment
cc-mode: {
	inject: [{ skill: "a", entrypoint: ["cli"] }]
	subagent: { effort: { haiku: { enabled: true, effort: "low" } } }
}
`,
			),
		).toEqual({
			...EMPTY,
			inject: [{ skill: "a", entrypoint: ["cli"] }],
			subagent: { effort: { haiku: { enabled: true, effort: "low" } } },
		});
	});
});
