import { describe, expect, test } from "bun:test";
import { decodeConfigFile } from "../hooks/config";

const path = "/home/.config/cc-mode/config.json";

function decode(config: unknown) {
	return decodeConfigFile(path, JSON.stringify(config));
}

describe("Config", () => {
	test("an empty document is an empty config", () => {
		expect(decode({})).toEqual({
			inject: [],
			system: [],
			subagent: { effort: {} },
		});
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
		expect(() => decodeConfigFile(path, "{")).toThrow(path);
		expect(() => decodeConfigFile("/c/config.soml", "inject: [")).toThrow(
			"/c/config.soml",
		);
	});
	test("reads SOML and JSON into the same config", () => {
		const soml = decodeConfigFile(
			"/c/config.soml",
			`# comment
inject: [{ skill: "a", entrypoint: ["cli"] }]
subagent: { effort: { haiku: { enabled: true, effort: "low" } } }
`,
		);
		const json = decodeConfigFile(
			"/c/config.json",
			JSON.stringify({
				inject: [{ skill: "a", entrypoint: ["cli"] }],
				subagent: { effort: { haiku: { enabled: true, effort: "low" } } },
			}),
		);
		expect(soml).toEqual(json);
	});
});
