import { describe, expect, test } from "bun:test";

import { discoverPluginSkills } from "../src/plugin-skills";
import type { FileSystem } from "../src/skill-files";
import { matchedSkillNames } from "../src/skill-mention";

function memoryFileSystem(files: Record<string, string>): FileSystem {
	const paths = Object.keys(files);
	const isDirectory = (path: string) =>
		paths.some((candidate) => candidate.startsWith(`${path}/`));

	return {
		exists: async (path) => path in files || isDirectory(path),
		read: async (path) => {
			const content = files[path];
			if (content === undefined) {
				throw new Error(`ENOENT: ${path}`);
			}
			return content;
		},
		list: async (path) => {
			if (path === undefined) {
				throw new Error("list requires a path");
			}
			const names = new Set<string>();
			for (const candidate of paths) {
				if (candidate.startsWith(`${path}/`)) {
					names.add(candidate.slice(path.length + 1).split("/")[0] as string);
				}
			}
			return Array.from(names).map((name) => ({
				name,
				kind: isDirectory(`${path}/${name}`) ? "dir" : "file",
			})) as Awaited<ReturnType<FileSystem["list"]>>;
		},
	};
}

const HOME = "/home";

function json(value: object): string {
	return JSON.stringify(value);
}

describe("discoverPluginSkills", () => {
	test("discovers skills through installPath as plugin:skill", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: json({
				enabledPlugins: { "wiki@market": true },
			}),
			[`${HOME}/.claude/plugins/installed_plugins.json`]: json({
				version: 2,
				plugins: {
					"wiki@market": [{ scope: "user", installPath: "/cache/wiki/1.0.0" }],
				},
			}),
			"/cache/wiki/1.0.0/skills/wiki/SKILL.md":
				"---\ndescription: d\n---\nWiki body.",
			"/cache/wiki/1.0.0/skills/other/SKILL.md":
				"---\nname: renamed\n---\nOther body.",
		});

		const skills = await discoverPluginSkills(fileSystem, HOME);

		expect(Array.from(skills.keys()).sort()).toEqual([
			"wiki:renamed",
			"wiki:wiki",
		]);
		expect(skills.get("wiki:wiki")).toEqual({
			name: "wiki:wiki",
			directory: "/cache/wiki/1.0.0/skills/wiki",
			body: "Wiki body.",
			disableModelInvocation: false,
			allowInvocationByName: false,
			model: undefined,
			effort: undefined,
			fork: false,
			agent: undefined,
		});
	});

	test("falls back to the local marketplace when installPath is missing", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: json({
				enabledPlugins: { "wiki@wiki": true },
				extraKnownMarketplaces: {
					wiki: { source: { source: "directory", path: "/code/wiki" } },
				},
			}),
			[`${HOME}/.claude/plugins/installed_plugins.json`]: json({
				plugins: {
					"wiki@wiki": [{ installPath: "/missing/cache/wiki/0.1.0" }],
				},
			}),
			"/code/wiki/.claude-plugin/marketplace.json": json({
				plugins: [{ name: "wiki", source: "./" }],
			}),
			"/code/wiki/skills/wiki/SKILL.md": "---\nname: wiki\n---\nBody.",
		});

		const skills = await discoverPluginSkills(fileSystem, HOME);

		expect(skills.get("wiki:wiki")?.directory).toBe("/code/wiki/skills/wiki");
	});

	test("prefers the directory marketplace over an installPath without skills", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: json({
				enabledPlugins: { "tool@market": true },
				extraKnownMarketplaces: {
					market: { source: { source: "directory", path: "/code/market" } },
				},
			}),
			[`${HOME}/.claude/plugins/installed_plugins.json`]: json({
				plugins: {
					"tool@market": [{ installPath: "/cache/market/tool/0.1.0" }],
				},
			}),
			"/cache/market/tool/0.1.0/.claude-plugin/plugin.json": "{}",
			"/code/market/.claude-plugin/marketplace.json": json({
				plugins: [{ name: "tool", source: "./plugins/tool" }],
			}),
			"/code/market/plugins/tool/skills/run/SKILL.md": "Run body.",
		});

		const skills = await discoverPluginSkills(fileSystem, HOME);

		expect(skills.get("tool:run")?.directory).toBe(
			"/code/market/plugins/tool/skills/run",
		);
	});

	test("finds a directory marketplace through known_marketplaces.json", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: json({
				enabledPlugins: { "tool@market": true },
			}),
			[`${HOME}/.claude/plugins/known_marketplaces.json`]: json({
				market: {
					source: { source: "directory", path: "/code/market" },
					installLocation: "/code/market",
				},
			}),
			"/code/market/.claude-plugin/marketplace.json": json({
				plugins: [{ name: "tool", source: "./plugins/tool" }],
			}),
			"/code/market/plugins/tool/skills/run/SKILL.md": "Run body.",
		});

		const skills = await discoverPluginSkills(fileSystem, HOME);

		expect(skills.get("tool:run")?.body).toBe("Run body.");
	});

	test("expands a ~/ marketplace path against home", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: json({
				enabledPlugins: { "tool@market": true },
				extraKnownMarketplaces: {
					market: { source: { source: "directory", path: "~/code/market" } },
				},
			}),
			[`${HOME}/code/market/.claude-plugin/marketplace.json`]: json({
				plugins: [{ name: "tool", source: "./plugins/tool" }],
			}),
			[`${HOME}/code/market/plugins/tool/skills/run/SKILL.md`]: "Run body.",
		});

		const skills = await discoverPluginSkills(fileSystem, HOME);

		expect(skills.get("tool:run")?.directory).toBe(
			`${HOME}/code/market/plugins/tool/skills/run`,
		);
	});

	test("keeps using installPath for non-directory marketplaces", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: json({
				enabledPlugins: { "tool@market": true },
				extraKnownMarketplaces: {
					market: { source: { source: "github", repo: "owner/market" } },
				},
			}),
			[`${HOME}/.claude/plugins/known_marketplaces.json`]: json({
				market: {
					source: { source: "github", repo: "owner/market" },
					installLocation: "/marketplaces/market",
				},
			}),
			[`${HOME}/.claude/plugins/installed_plugins.json`]: json({
				plugins: {
					"tool@market": [{ installPath: "/cache/market/tool/1.0.0" }],
				},
			}),
			"/cache/market/tool/1.0.0/skills/run/SKILL.md": "Cached body.",
			"/marketplaces/market/.claude-plugin/marketplace.json": json({
				plugins: [{ name: "tool", source: "./plugins/tool" }],
			}),
			"/marketplaces/market/plugins/tool/skills/run/SKILL.md": "Clone body.",
		});

		const skills = await discoverPluginSkills(fileSystem, HOME);

		expect(skills.get("tool:run")?.body).toBe("Cached body.");
	});

	test("resolves a nested marketplace source path", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: json({
				enabledPlugins: { "tool@market": true },
				extraKnownMarketplaces: {
					market: { source: { source: "directory", path: "/code/market" } },
				},
			}),
			"/code/market/.claude-plugin/marketplace.json": json({
				plugins: [{ name: "tool", source: "./plugins/tool" }],
			}),
			"/code/market/plugins/tool/skills/run/SKILL.md": "Run body.",
		});

		const skills = await discoverPluginSkills(fileSystem, HOME);

		expect(skills.get("tool:run")?.body).toBe("Run body.");
	});

	test("ignores disabled plugins", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: json({
				enabledPlugins: { "wiki@market": false },
			}),
			[`${HOME}/.claude/plugins/installed_plugins.json`]: json({
				plugins: { "wiki@market": [{ installPath: "/cache/wiki" }] },
			}),
			"/cache/wiki/skills/wiki/SKILL.md": "Body.",
		});

		expect((await discoverPluginSkills(fileSystem, HOME)).size).toBe(0);
	});

	test("skips plugins that resolve to no root", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: json({
				enabledPlugins: { "ghost@nowhere": true },
			}),
		});

		expect((await discoverPluginSkills(fileSystem, HOME)).size).toBe(0);
	});

	test("treats missing settings as no plugins", async () => {
		const skills = await discoverPluginSkills(memoryFileSystem({}), HOME);

		expect(skills.size).toBe(0);
	});

	test("propagates malformed settings", async () => {
		const fileSystem = memoryFileSystem({
			[`${HOME}/.claude/settings.json`]: "{ not json",
		});

		await expect(discoverPluginSkills(fileSystem, HOME)).rejects.toThrow();
	});
});

describe("plugin skill mentions", () => {
	const skills = new Map([
		[
			"wiki:wiki",
			{
				name: "wiki:wiki",
				directory: "/code/wiki/skills/wiki",
				body: "B",
				disableModelInvocation: false,
				allowInvocationByName: false,
				model: undefined,
				effort: undefined,
				fork: false,
				agent: undefined,
			},
		],
	]);

	test.each([
		"use /wiki:wiki?",
		"use /wiki:wiki ?",
		"see /wiki:wiki now",
	])("matches %p", (text) => {
		expect(
			matchedSkillNames(text, skills, { matchesLeadingCommand: false }),
		).toEqual(["wiki:wiki"]);
	});
});
