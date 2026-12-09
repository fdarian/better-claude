import { describe, expect, test } from "bun:test";
import { entrypointOf, skillsFor, systemSourcesFor } from "../hooks/cc-mode";

describe("entrypointOf", () => {
	test("names a Remote Control worker remote-control", () => {
		expect(entrypointOf("sdk-cli", "bridge")).toBe("remote-control");
	});
	test("keeps every other entrypoint", () => {
		expect(entrypointOf("sdk-cli", undefined)).toBe("sdk-cli");
		expect(entrypointOf("claude-desktop", "bridge")).toBe("claude-desktop");
		expect(entrypointOf(undefined, "bridge")).toBe(undefined);
	});
});

describe("skillsFor", () => {
	const home = "/home";
	const model = "claude-opus-5-5";
	test("matches entrypoint and cwd, including subdirectories", () => {
		const rules = [
			{ skill: "wiki:wiki", entrypoint: ["cli"], cwd: "~/.agents/wiki/" },
			{ skill: "mode-thinker", entrypoint: ["claude-desktop"] },
			{ skill: "everywhere" },
		];
		expect(
			skillsFor(rules, {
				entrypoint: "cli",
				cwd: "/home/.agents/wiki",
				home,
				model,
			}),
		).toEqual(["wiki:wiki", "everywhere"]);
		expect(
			skillsFor(rules, {
				entrypoint: "cli",
				cwd: "/home/.agents/wiki/a",
				home,
				model,
			}),
		).toEqual(["wiki:wiki", "everywhere"]);
		expect(
			skillsFor(rules, {
				entrypoint: "cli",
				cwd: "/home/.agents/wikis",
				home,
				model,
			}),
		).toEqual(["everywhere"]);
		expect(
			skillsFor(rules, {
				entrypoint: "claude-desktop",
				cwd: "/x",
				home,
				model,
			}),
		).toEqual(["mode-thinker", "everywhere"]);
		expect(
			skillsFor(rules, { entrypoint: undefined, cwd: "/x", home, model }),
		).toEqual(["everywhere"]);
	});
	test("takes absolute cwd patterns as written and deduplicates skills", () => {
		expect(
			skillsFor(
				[
					{ skill: "a", cwd: "/" },
					{ skill: "a", cwd: "/repo" },
				],
				{ entrypoint: "cli", cwd: "/repo", home, model },
			),
		).toEqual(["a"]);
	});
	test("matches model patterns as case-insensitive substrings, ANDed with the other filters", () => {
		const rules = [
			{ skill: "opus-only", model: ["OPUS"] },
			{ skill: "either", model: ["sonnet", "opus"] },
			{ skill: "cli-haiku", entrypoint: ["cli"], model: ["haiku"] },
			{ skill: "everywhere" },
		];
		const invoke = (entrypoint: string, id: string) =>
			skillsFor(rules, { entrypoint, cwd: "/x", home, model: id });
		expect(invoke("cli", "claude-opus-5-5")).toEqual([
			"opus-only",
			"either",
			"everywhere",
		]);
		expect(invoke("cli", "claude-opus-5-5[1m]")).toEqual([
			"opus-only",
			"either",
			"everywhere",
		]);
		expect(invoke("cli", "claude-sonnet-5-5")).toEqual([
			"either",
			"everywhere",
		]);
		expect(invoke("cli", "claude-haiku-4-5")).toEqual([
			"cli-haiku",
			"everywhere",
		]);
		expect(invoke("claude-desktop", "claude-haiku-4-5")).toEqual([
			"everywhere",
		]);
	});
});

describe("systemSourcesFor", () => {
	const invocation = {
		entrypoint: "cli",
		cwd: "/home/code/app",
		home: "/home",
		model: "claude-opus-5-5",
	};
	test("applies the inject matching and expands ~", () => {
		const rules = [
			{ file: "~/a.md", name: "a", cwd: "~/code" },
			{ file: "/b.md", name: "b", entrypoint: ["claude-desktop"] },
			{ file: "/c.md", name: "c", model: ["opus"] },
		];
		expect(systemSourcesFor(rules, invocation)).toEqual([
			{ name: "a", noLog: false, file: "/home/a.md" },
			{ name: "c", noLog: false, file: "/c.md" },
		]);
	});
	test("keeps shell rules under their name", () => {
		const rules = [
			{ shell: "echo hi", name: "greeting" },
			{ shell: "echo no", name: "gated", model: ["haiku"] },
		];
		expect(systemSourcesFor(rules, invocation)).toEqual([
			{ name: "greeting", noLog: false, shell: "echo hi" },
		]);
	});
	test("dedupes rules sharing a name and a source", () => {
		const rules = [
			{ shell: "echo hi", name: "greeting" },
			{ shell: "echo hi", name: "greeting", model: ["opus"] },
			{ file: "~/a.md", name: "a" },
			{ file: "/home/a.md", name: "a", cwd: "~/code" },
		];
		expect(systemSourcesFor(rules, invocation)).toEqual([
			{ name: "greeting", noLog: false, shell: "echo hi" },
			{ name: "a", noLog: false, file: "/home/a.md" },
		]);
	});
	test("a shared name is noLog when any matched rule sets it", () => {
		const rules = [
			{ shell: "echo hi", name: "greeting" },
			{ shell: "echo hi", name: "greeting", noLog: true },
			{ file: "/a.md", name: "a", noLog: true },
			{ file: "/a.md", name: "a" },
			{ file: "/b.md", name: "b", noLog: true, cwd: "/elsewhere" },
		];
		expect(systemSourcesFor(rules, invocation)).toEqual([
			{ name: "greeting", noLog: true, shell: "echo hi" },
			{ name: "a", noLog: true, file: "/a.md" },
		]);
	});
	test("throws when matched rules share a name but not a source", () => {
		for (const rules of [
			[
				{ shell: "echo a", name: "x" },
				{ shell: "echo b", name: "x" },
			],
			[
				{ file: "/a.md", name: "x" },
				{ file: "/b.md", name: "x" },
			],
			[
				{ file: "/a.md", name: "x" },
				{ shell: "cat /a.md", name: "x" },
			],
		]) {
			expect(() => systemSourcesFor(rules, invocation)).toThrow(
				"system rules share the name x",
			);
		}
	});
	test("ignores a shared name when only one rule matches", () => {
		const rules = [
			{ file: "/a.md", name: "x" },
			{ file: "/b.md", name: "x", model: ["haiku"] },
		];
		expect(systemSourcesFor(rules, invocation)).toEqual([
			{ name: "x", noLog: false, file: "/a.md" },
		]);
	});
});
