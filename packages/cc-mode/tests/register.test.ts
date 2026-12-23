import { expect, test } from "bun:test";
import type {
	EngineInterface,
	On,
	PromptComposeInput,
	PromptComposeResult,
	PromptSubmitInput,
	PromptSubmitResult,
	SessionAppendInput,
	SessionAppendResult,
	SessionCompactInput,
	SessionCompactResult,
	TurnStepInput,
	TurnStepResult,
} from "claude-code";
import { register } from "../hooks/register";

type SubmitHook = (
	engine: EngineInterface,
	event: PromptSubmitInput,
	next: (event: PromptSubmitInput) => Promise<PromptSubmitResult>,
) => Promise<PromptSubmitResult>;

type CompactHook = (
	engine: EngineInterface,
	event: SessionCompactInput,
	next: (event: SessionCompactInput) => Promise<SessionCompactResult>,
) => Promise<SessionCompactResult>;

type RenderHook = (
	engine: EngineInterface,
	event: { surface: string; requestId: string; props: { text: string } },
	next: (event: unknown) => Promise<unknown>,
) => Promise<unknown>;

type AppendHook = (
	engine: EngineInterface,
	event: SessionAppendInput,
	next: (event: SessionAppendInput) => Promise<SessionAppendResult>,
) => Promise<SessionAppendResult>;

function promptRow(uuid: string): SessionAppendInput {
	return {
		uuid,
		door: "prompt",
		origin: { kind: "sdk" },
		message: { type: "user", role: "user", content: [] },
	};
}

/** Like React, drops the `false` of a skipped `cond && <Element />` child. */
const jsxFactory = (tag: unknown, props: unknown, ...children: unknown[]) => ({
	tag,
	props,
	children: children.filter((child) => child !== false),
});

const CONFIG_PATH = "/home/.config/better-claude/config.soml";

/** SOML is a JSON superset, so the `cc-mode` section is written as JSON. */
function configFile(section: unknown): string {
	return JSON.stringify({ "cc-mode": section });
}

const DESKTOP_CONFIG = configFile({
	inject: [
		{ skill: "mode-thinker", entrypoint: ["claude-desktop"] },
		{ skill: "use-oagent", entrypoint: ["claude-desktop"] },
	],
});
const EMPTY_CONFIG = configFile({ inject: [] });

const SKILL_FILES: Record<string, string> = {
	"/home/.claude/skills/mode-thinker/SKILL.md": "Think.",
	"/home/.claude/skills/use-oagent/SKILL.md": "Delegate.",
	"/home/.claude/settings.json": JSON.stringify({
		enabledPlugins: { "wiki@wiki": true },
	}),
	"/home/.claude/plugins/installed_plugins.json": JSON.stringify({
		plugins: { "wiki@wiki": [{ installPath: "/cache/wiki" }] },
	}),
	"/cache/wiki/skills/wiki/SKILL.md": "Wiki.",
	"/home/prompts/wiki.md": "Wiki rules.",
	"/home/prompts/style.txt": "Terse.",
	"/other/style.md": "Verbose.",
};

/** An in-memory `$.fs` holding the skills above plus the cc-mode config. */
function fsWith(config: () => string) {
	return fsOf(() => ({
		...SKILL_FILES,
		[CONFIG_PATH]: config(),
	}));
}

function fsOf(files: () => Record<string, string>) {
	const isDirectory = (path: string) =>
		Object.keys(files()).some((file) => file.startsWith(`${path}/`));
	return {
		exists: async (path: string) => path in files() || isDirectory(path),
		read: async (path: string) => {
			const content = files()[path];
			if (content === undefined) throw new Error(`ENOENT: ${path}`);
			return content;
		},
		list: async (path: string) =>
			Array.from(
				new Set(
					Object.keys(files())
						.filter((file) => file.startsWith(`${path}/`))
						.map((file) => file.slice(path.length + 1).split("/")[0]),
				),
			).map((name) => ({
				name,
				kind: isDirectory(`${path}/${name}`) ? "dir" : "file",
			})),
	};
}

function skillNames(context: readonly string[] | undefined): string[] {
	return (context ?? []).flatMap((block) => {
		const match = /^<skill name="([^"]+)">/.exec(block);
		return match?.[1] === undefined ? [] : [match[1]];
	});
}

function hooks() {
	const registered = new Map<string, unknown>();
	register(((event: string, hook: unknown, filteredHook?: unknown) =>
		registered.set(event, filteredHook ?? hook)) as unknown as On);
	return registered;
}

test("registers prompt.submit and compaction re-arm", () => {
	expect(Array.from(hooks().keys())).toEqual([
		"prompt.submit",
		"prompt.compose",
		"session.append",
		"turn.step",
		"session.compact",
		"ui.render",
	]);
});

type ComposeHook = (
	engine: EngineInterface,
	event: PromptComposeInput,
	next: (event: PromptComposeInput) => Promise<PromptComposeResult>,
) => Promise<PromptComposeResult>;

const ENGINE_SECTION = {
	id: "intro",
	text: "Intro.",
	scope: "shared",
} as const;

function composeInput(
	overrides: Partial<PromptComposeInput>,
): PromptComposeInput {
	return {
		model: "claude-opus-5-5",
		promptModel: "claude-opus-5-5",
		surfaces: [],
		tools: [],
		outputStyle: null,
		traits: [],
		...overrides,
	};
}

type ProcessRun = (
	argv: readonly string[],
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

function composeEngine(
	config: string,
	cwd = "/project",
	run: ProcessRun = async () => {
		throw new Error("unexpected process.run");
	},
) {
	return {
		process: { run },
		session: { cwd: async () => cwd },
		env: {
			get: async (key: string) =>
				key === "CLAUDE_CODE_ENTRYPOINT" ? "cli" : "/home",
		},
		fs: fsWith(() => config),
	} as unknown as EngineInterface;
}

const engineNext = async () => ({ sections: [ENGINE_SECTION] });

test("prompt.compose appends one session section per matching system rule", async () => {
	const compose = hooks().get("prompt.compose") as ComposeHook;
	const config = configFile({
		system: [
			{ file: "~/prompts/wiki.md", name: "wiki", cwd: "/project" },
			{ file: "/home/prompts/style.txt", name: "style", model: ["opus"] },
			{ file: "/other/style.md", name: "style", model: ["haiku"] },
			{ file: "/home/prompts/wiki.md", name: "wiki", cwd: "/elsewhere" },
		],
	});
	const result = await compose(
		composeEngine(config),
		composeInput({}),
		engineNext,
	);
	expect(result.sections).toEqual([
		ENGINE_SECTION,
		{ id: "cc-mode:wiki", text: "Wiki rules.", scope: "session" },
		{ id: "cc-mode:style", text: "Terse.", scope: "session" },
	]);
});

test("prompt.compose appends the stdout of a system shell rule", async () => {
	const compose = hooks().get("prompt.compose") as ComposeHook;
	const config = configFile({
		system: [{ shell: "cat think.md", name: "think" }],
	});
	const calls: (readonly string[])[] = [];
	const result = await compose(
		composeEngine(config, "/project", async (argv) => {
			calls.push(argv);
			return { exitCode: 0, stdout: "Think.\n", stderr: "" };
		}),
		composeInput({}),
		engineNext,
	);
	expect(calls).toEqual([["bash", "-c", "cat think.md"]]);
	expect(result.sections).toEqual([
		ENGINE_SECTION,
		{ id: "cc-mode:think", text: "Think.", scope: "session" },
	]);
});

test("prompt.compose still injects a noLog system rule", async () => {
	const compose = hooks().get("prompt.compose") as ComposeHook;
	const config = configFile({
		system: [{ shell: "cat quiet.md", name: "quiet", noLog: true }],
	});
	const result = await compose(
		composeEngine(config, "/project", async () => ({
			exitCode: 0,
			stdout: "Quiet.\n",
			stderr: "",
		})),
		composeInput({}),
		engineNext,
	);
	expect(result.sections).toEqual([
		ENGINE_SECTION,
		{ id: "cc-mode:quiet", text: "Quiet.", scope: "session" },
	]);
});

test("prompt.compose throws when a system shell command fails", async () => {
	const compose = hooks().get("prompt.compose") as ComposeHook;
	const config = configFile({
		system: [{ shell: "false", name: "broken" }],
	});
	await expect(
		compose(
			composeEngine(config, "/project", async () => ({
				exitCode: 2,
				stdout: "",
				stderr: "boom",
			})),
			composeInput({}),
			engineNext,
		),
	).rejects.toThrow("exit 2");
});

test("prompt.compose matches the model the request is for", async () => {
	const compose = hooks().get("prompt.compose") as ComposeHook;
	const config = configFile({
		system: [{ file: "/home/prompts/wiki.md", name: "wiki", model: ["haiku"] }],
	});
	const result = await compose(
		composeEngine(config),
		composeInput({ model: "claude-haiku-5-5" }),
		engineNext,
	);
	expect(result.sections.map((section) => section.id)).toEqual([
		"intro",
		"cc-mode:wiki",
	]);
});

test("prompt.compose leaves a teammate's render of its lead's prompt alone", async () => {
	const compose = hooks().get("prompt.compose") as ComposeHook;
	const config = configFile({
		system: [{ file: "/missing.md", name: "missing" }],
	});
	const result = await compose(
		composeEngine(config),
		composeInput({ traits: ["teammate"] }),
		engineNext,
	);
	expect(result.sections).toEqual([ENGINE_SECTION]);
});

test("prompt.compose throws on an unreadable file or a shared name", async () => {
	const compose = hooks().get("prompt.compose") as ComposeHook;
	await expect(
		compose(
			composeEngine(
				configFile({
					system: [{ file: "/missing.md", name: "missing" }],
				}),
			),
			composeInput({}),
			engineNext,
		),
	).rejects.toThrow("ENOENT");
	await expect(
		compose(
			composeEngine(
				configFile({
					system: [
						{ file: "/home/prompts/style.txt", name: "style" },
						{ file: "/other/style.md", name: "style" },
					],
				}),
			),
			composeInput({}),
			engineNext,
		),
	).rejects.toThrow("system rules share the name style");
});

test("rules gate by entrypoint and cwd, skipping mid-prompt mentions", async () => {
	const submit = hooks().get("prompt.submit") as SubmitHook;
	const config = configFile({
		inject: [
			{ skill: "wiki:wiki", entrypoint: ["cli"], cwd: "~/.agents/wiki" },
			{
				skill: "mode-thinker",
				entrypoint: ["claude-desktop", "remote-control"],
			},
		],
	});
	const cases = [
		{
			entrypoint: "cli",
			cwd: "/home/.agents/wiki",
			text: "hi",
			want: ["wiki:wiki"],
		},
		{
			entrypoint: "cli",
			cwd: "/home/.agents/wiki/notes",
			text: "hi",
			want: ["wiki:wiki"],
		},
		{
			entrypoint: "cli",
			cwd: "/home/.agents/wiki",
			text: "use /wiki:wiki",
			want: [],
		},
		{ entrypoint: "cli", cwd: "/home/.agents/wikis", text: "hi", want: [] },
		{
			entrypoint: "claude-desktop",
			cwd: "/home/.agents/wiki",
			text: "hi",
			want: ["mode-thinker"],
		},
		{
			entrypoint: "sdk-cli",
			environmentKind: "bridge",
			cwd: "/x",
			text: "hi",
			want: ["mode-thinker"],
		},
		{ entrypoint: "sdk-cli", cwd: "/x", text: "hi", want: [] },
		{ entrypoint: undefined, cwd: "/home/.agents/wiki", text: "hi", want: [] },
	];
	for (const item of cases) {
		const engine = {
			state: { get: async () => ({ value: undefined }), set: async () => {} },
			session: {
				turns: async () => 0,
				cwd: async () => item.cwd,
				root: async () => item.cwd,
				model: async () => "claude-opus-5-5",
			},
			env: {
				get: async (key: string) => {
					if (key === "CLAUDE_CODE_ENTRYPOINT") return item.entrypoint;
					if (key === "CLAUDE_CODE_ENVIRONMENT_KIND")
						return "environmentKind" in item ? item.environmentKind : undefined;
					return "/home";
				},
			},
			fs: fsWith(() => config),
		} as unknown as EngineInterface;
		await submit(
			engine,
			{ text: item.text, wait: false, origin: { kind: "composer" } },
			async (input) => {
				expect(skillNames(input.context)).toEqual(item.want);
				return { text: input.text, context: input.context };
			},
		);
	}
});

/** The skills a first prompt injects when the better-claude config file holds `configText`, or is absent. */
async function injectedFrom(configText?: string): Promise<readonly string[]> {
	const submit = hooks().get("prompt.submit") as SubmitHook;
	const files = { ...SKILL_FILES };
	if (configText !== undefined) files[CONFIG_PATH] = configText;
	const engine = {
		state: { get: async () => ({ value: undefined }), set: async () => {} },
		session: {
			turns: async () => 0,
			cwd: async () => "/project",
			root: async () => "/project",
			model: async () => "claude-opus-5-5",
		},
		env: { get: async () => "/home" },
		fs: fsOf(() => files),
	} as unknown as EngineInterface;
	let injected: readonly string[] = [];
	await submit(
		engine,
		{ text: "hi", wait: false, origin: { kind: "composer" } },
		async (input) => {
			injected = skillNames(input.context);
			return { text: input.text };
		},
	);
	return injected;
}

test("the cc-mode section of the better-claude config.soml is read", async () => {
	expect(
		await injectedFrom(`# SOML
other-plugin: { anything: true }
cc-mode: { inject: [{ skill: "mode-thinker" }] }
`),
	).toEqual(["mode-thinker"]);
});

test("no config file means no rules", async () => {
	expect(await injectedFrom()).toEqual([]);
});

test("a config file without a cc-mode section means no rules", async () => {
	expect(await injectedFrom("other-plugin: { anything: true }")).toEqual([]);
});

test("an unknown key in the cc-mode section throws, naming the file", async () => {
	await expect(
		injectedFrom('cc-mode: { inject: [{ skill: "a", cwdd: "/x" }] }'),
	).rejects.toThrow(CONFIG_PATH);
	await expect(injectedFrom("cc-mode: { injects: [] }")).rejects.toThrow(
		"Expected no excess property",
	);
});

test("a config that does not parse throws, naming the file", async () => {
	await expect(injectedFrom("cc-mode: {")).rejects.toThrow(CONFIG_PATH);
});

test("user rows show recorded skills after the original row on every surface", async () => {
	const render = hooks().get("ui.render") as RenderHook;
	const originalFactory = Object.getOwnPropertyDescriptor(globalThis, "h");
	Object.defineProperty(globalThis, "h", {
		configurable: true,
		value: jsxFactory,
	});
	try {
		const engine = {
			state: {
				get: async (ref: unknown) => {
					expect(ref).toEqual({ plugin: "cc-mode", key: "injections" });
					return {
						value: [{ uuid: "first", skills: ["use-oagent", "mode-thinker"] }],
					};
				},
			},
			ui: { resolve: () => ({ Box: "Box", Text: "Text" }) },
		} as unknown as EngineInterface;
		const event = {
			surface: "desktop",
			requestId: "first",
			props: { text: "hello" },
		};
		const row = { original: true };
		expect(
			await render(engine, event, async (input) => {
				expect(input).toBe(event);
				return row;
			}),
		).toEqual({
			tag: "Box",
			props: { flexDirection: "column" },
			children: [
				row,
				{
					tag: "Text",
					props: { dimColor: true },
					children: ["Auto-applied skills: ", "use-oagent, mode-thinker"],
				},
			],
		});
		expect(
			await render(
				engine,
				{ surface: "desktop", requestId: "other", props: { text: "hello" } },
				async () => row,
			),
		).toBe(row);
		expect(
			await render(
				engine,
				{ surface: "terminal", requestId: "first", props: { text: "hello" } },
				async () => row,
			),
		).toEqual({
			tag: "Box",
			props: { flexDirection: "column" },
			children: [
				row,
				{
					tag: "Text",
					props: { dimColor: true },
					children: ["Auto-applied skills: ", "use-oagent, mode-thinker"],
				},
			],
		});
		expect(
			await render(
				{
					state: { get: async () => ({ value: undefined }) },
				} as unknown as EngineInterface,
				event,
				async () => row,
			),
		).toBe(row);
	} finally {
		if (originalFactory === undefined) Reflect.deleteProperty(globalThis, "h");
		else Object.defineProperty(globalThis, "h", originalFactory);
	}
});

test("desktop indicator binds worktree prompts by UUID, not rendered text", async () => {
	const registered = hooks();
	const submit = registered.get("prompt.submit") as SubmitHook;
	const render = registered.get("ui.render") as RenderHook;
	const append = registered.get("session.append") as AppendHook;
	const state = new Map<string, unknown>();
	const engine = {
		state: {
			get: async (ref: { key: string }) => ({ value: state.get(ref.key) }),
			set: async (ref: { key: string }, value: unknown) => {
				state.set(ref.key, value);
			},
		},
		session: {
			turns: async () => 0,
			cwd: async () => "/project",
			root: async () => "/project",
			model: async () => "claude-opus-5-5",
		},
		env: {
			get: async (key: string) =>
				key === "CLAUDE_CODE_ENTRYPOINT" ? "claude-desktop" : "/home",
		},
		fs: fsWith(() => DESKTOP_CONFIG),
		ui: { resolve: () => ({ Box: "Box", Text: "Text" }) },
	} as unknown as EngineInterface;
	const blocks = [
		"<system-reminder>Worktree.</system-reminder>\n\n",
		"Do\twork.",
	];
	const text = blocks.join("\n");
	await submit(
		engine,
		{ text, wait: false, origin: { kind: "sdk" } },
		async (input) => {
			expect(input.text).toBe(text);
			return { text: input.text, context: input.context };
		},
	);
	expect(state.get("pending")).toEqual({
		skills: ["mode-thinker", "use-oagent"],
		system: [],
	});
	expect(state.has("injections")).toBe(false);
	for (const event of [
		{ ...promptRow("subagent"), agentId: "worker" },
		{ ...promptRow("response"), door: "response" as const },
		{
			...promptRow("attachment"),
			message: { type: "attachment" as const, content: [] },
		},
	]) {
		await append(engine, event, async (input) => ({
			uuid: input.uuid,
			message: input.message,
		}));
		expect(state.get("pending")).toEqual({
			skills: ["mode-thinker", "use-oagent"],
			system: [],
		});
	}
	await append(engine, promptRow("first"), async (input) => ({
		uuid: input.uuid,
		message: input.message,
	}));
	expect(state.get("pending")).toBeNull();
	expect(state.get("injections")).toEqual([
		{
			uuid: "first",
			skills: ["mode-thinker", "use-oagent"],
			system: [],
		},
	]);
	const originalFactory = Object.getOwnPropertyDescriptor(globalThis, "h");
	Object.defineProperty(globalThis, "h", {
		configurable: true,
		value: jsxFactory,
	});
	try {
		const row = { original: true };
		expect(
			await render(
				engine,
				{ surface: "desktop", requestId: "first", props: { text: "Do work." } },
				async () => row,
			),
		).toEqual({
			tag: "Box",
			props: { flexDirection: "column" },
			children: [
				row,
				{
					tag: "Text",
					props: { dimColor: true },
					children: ["Auto-applied skills: ", "mode-thinker, use-oagent"],
				},
			],
		});
	} finally {
		if (originalFactory === undefined) Reflect.deleteProperty(globalThis, "h");
		else Object.defineProperty(globalThis, "h", originalFactory);
	}
});

test("dropped submissions and non-injected later prompts cannot bind stale skills", async () => {
	for (const dropped of [true, false]) {
		const registered = hooks();
		const submit = registered.get("prompt.submit") as SubmitHook;
		const append = registered.get("session.append") as AppendHook;
		const render = registered.get("ui.render") as RenderHook;
		const state = new Map<string, unknown>();
		const session = { turns: 0, disabled: false };
		const engine = {
			state: {
				get: async (ref: { key: string }) => ({ value: state.get(ref.key) }),
				set: async (ref: { key: string }, value: unknown) => {
					state.set(ref.key, value);
				},
			},
			session: {
				turns: async () => session.turns,
				cwd: async () => "/project",
				root: async () => "/project",
				model: async () => "claude-opus-5-5",
			},
			env: {
				get: async (key: string) =>
					key === "CLAUDE_CODE_ENTRYPOINT" ? "claude-desktop" : "/home",
			},
			fs: fsWith(() => (session.disabled ? EMPTY_CONFIG : DESKTOP_CONFIG)),
		} as unknown as EngineInterface;
		const event: PromptSubmitInput = {
			text: "same prompt",
			wait: false,
			origin: { kind: "sdk" },
		};
		await submit(engine, event, async (input) =>
			dropped
				? { drop: "blocked" }
				: { text: input.text, context: input.context },
		);
		if (dropped) {
			expect(state.get("pending")).toEqual({
				skills: ["mode-thinker", "use-oagent"],
				system: [],
			});
			session.disabled = true;
		} else {
			await append(engine, promptRow("first"), async (input) => ({
				uuid: input.uuid,
				message: input.message,
			}));
			session.turns = 1;
		}
		await submit(engine, event, async (input) => ({ text: input.text }));
		expect(state.get("pending")).toBeNull();
		await append(engine, promptRow("later"), async (input) => ({
			uuid: input.uuid,
			message: input.message,
		}));
		expect(state.get("injections")).toEqual(
			dropped
				? undefined
				: [
						{
							uuid: "first",
							skills: ["mode-thinker", "use-oagent"],
							system: [],
						},
					],
		);
		const row = { original: true };
		expect(
			await render(
				engine,
				{
					surface: "desktop",
					requestId: "later",
					props: { text: event.text },
				},
				async () => row,
			),
		).toBe(row);
	}
});

test("uses transcript turns even when newly loaded or reloaded", async () => {
	for (const turns of [0, 1, 2, 100]) {
		for (const label of ["initial load", "reload", "resume"]) {
			const hook = hooks().get("prompt.submit") as SubmitHook | undefined;
			if (hook === undefined) throw new Error("Missing prompt hook");
			const notices: unknown[] = [];
			const engine = {
				state: {
					get: async () => ({ value: undefined }),
					set: async (ref: unknown, value: unknown) => {
						expect(ref).toEqual({ plugin: "cc-mode", key: "pending" });
						notices.push(value);
					},
				},
				session: {
					turns: async () => turns,
					cwd: async () => "/project",
					root: async () => "/project",
					model: async () => "claude-opus-5-5",
					append: async (notice: unknown) => {
						notices.push(notice);
					},
				},
				env: {
					get: async (key: string) => {
						if (key === "CLAUDE_CODE_ENTRYPOINT") return "claude-desktop";
						if (turns !== 0)
							throw new Error("Later prompts must not read config or skills");
						return "/home";
					},
				},
				fs: fsWith(() => DESKTOP_CONFIG),
			} as unknown as EngineInterface;
			const event: PromptSubmitInput = {
				text: label,
				wait: false,
				origin: { kind: "composer" },
				context: ["Existing context"],
			};
			const forwarded: PromptSubmitInput[] = [];
			await hook(engine, event, async (input) => {
				expect(notices).toEqual(
					turns === 0
						? [null, { skills: ["mode-thinker", "use-oagent"], system: [] }]
						: [null],
				);
				forwarded.push(input);
				return { text: input.text, context: input.context };
			});
			expect(forwarded).toHaveLength(1);
			expect(forwarded[0]?.context).toHaveLength(turns === 0 ? 3 : 1);
			expect(notices).toHaveLength(turns === 0 ? 2 : 1);
			if (turns !== 0) expect(forwarded[0]).toBe(event);
		}
	}
});

test("compaction re-arms exactly one prompt, only after next succeeds", async () => {
	for (const config of [DESKTOP_CONFIG, EMPTY_CONFIG]) {
		const registered = hooks();
		const submit = registered.get("prompt.submit") as SubmitHook | undefined;
		const compact = registered.get("session.compact") as
			| CompactHook
			| undefined;
		if (submit === undefined || compact === undefined)
			throw new Error("Missing hooks");
		const state: { value: string | null | undefined } = { value: undefined };
		const writes: (string | null)[] = [];
		const engine = {
			state: {
				get: async (ref: { key: string }) => ({
					value: ref.key === "compacted" ? state.value : undefined,
				}),
				set: async (
					ref: { plugin: string; key: string },
					value: string | null,
				) => {
					if (ref.key === "pending") return;
					expect(ref).toEqual({ plugin: "cc-mode", key: "compacted" });
					state.value = value;
					writes.push(value);
				},
			},
			session: {
				turns: async () => 10,
				cwd: async () => "/project",
				root: async () => "/project",
				model: async () => "claude-opus-5-5",
				append: async () => {},
			},
			env: {
				get: async (key: string) =>
					key === "CLAUDE_CODE_ENTRYPOINT" ? "claude-desktop" : "/home",
			},
			fs: fsWith(() => config),
		} as unknown as EngineInterface;
		const event: PromptSubmitInput = {
			text: "hello",
			wait: false,
			origin: { kind: "composer" },
		};
		const compactEvent: SessionCompactInput = {
			trigger: "manual",
			messages: [],
		};
		const compactResult: SessionCompactResult = { messages: [] };
		await expect(
			compact(engine, compactEvent, async () => {
				throw new Error("Compaction failed");
			}),
		).rejects.toThrow("Compaction failed");
		expect(writes).toEqual([]);
		expect(
			await compact(engine, compactEvent, async () => {
				expect(state.value).toBeUndefined();
				return compactResult;
			}),
		).toBe(compactResult);
		expect(writes).toEqual(["pending"]);
		await submit(engine, event, async (input) => {
			expect(state.value).toBeNull();
			expect(input.context).toHaveLength(config === DESKTOP_CONFIG ? 2 : 0);
			return { text: input.text, context: input.context };
		});
		await submit(engine, event, async (input) => {
			expect(input).toBe(event);
			return { text: input.text };
		});
		expect(writes).toEqual(["pending", null]);
	}
});

type StepHook = (
	engine: EngineInterface,
	event: TurnStepInput,
	next: (event: TurnStepInput) => AsyncGenerator<never, TurnStepResult>,
) => AsyncGenerator<never, TurnStepResult>;

async function runStep(
	hook: StepHook,
	engine: EngineInterface,
	event: TurnStepInput,
	next: (event: TurnStepInput) => AsyncGenerator<never, TurnStepResult>,
) {
	const stream = hook(engine, event, next);
	for (;;) {
		const item = await stream.next();
		if (item.done === true) return item.value;
	}
}

test("turn.step overrides effort for enabled subagent families only", async () => {
	const step = hooks().get("turn.step") as StepHook;
	const config = configFile({
		subagent: {
			effort: {
				sonnet: { enabled: true, effort: "low" },
				opus: { enabled: false, effort: "max" },
			},
		},
	});
	const engine = {
		state: { get: async () => ({ value: undefined }) },
		env: { get: async () => "/home" },
		fs: {
			exists: async (path: string) => path === CONFIG_PATH,
			read: async () => config,
		},
		agent: { list: async () => [{ id: "a", type: "general-purpose" }] },
		session: { cwd: async () => "/project" },
	} as unknown as EngineInterface;
	const sent: TurnStepInput[] = [];
	// biome-ignore lint/correctness/useYield: stub for the stream beneath
	const next = async function* (input: TurnStepInput) {
		sent.push(input);
		return {} as TurnStepResult;
	};
	const base = { effort: "high", messageCount: 1 } as const;

	const main = { ...base, model: "claude-sonnet-5-5" } as TurnStepInput;
	await runStep(step, engine, main, next);
	expect(sent.at(-1)).toBe(main);

	const sonnet = { ...main, agentId: "a" } as TurnStepInput;
	await runStep(step, engine, sonnet, next);
	expect(sent.at(-1)).toEqual({ ...sonnet, effort: "low" });

	for (const model of ["claude-opus-5", "claude-haiku-5", "gpt-6"]) {
		const event = { ...sonnet, model } as TurnStepInput;
		await runStep(step, engine, event, next);
		expect(sent.at(-1)).toBe(event);
	}
});

test("turn.step keeps the effort an agent definition sets", async () => {
	const step = hooks().get("turn.step") as StepHook;
	const files: Record<string, string> = {
		[CONFIG_PATH]: configFile({
			subagent: { effort: { sonnet: { enabled: true, effort: "low" } } },
		}),
		"/project/.claude/agents/browser.md":
			"---\nname: browser\neffort: medium\n---\nbody",
		"/home/.claude/agents/reviewer.md":
			"---\nname: reviewer\nmodel: sonnet\n---\nbody",
	};
	const engine = {
		env: { get: async () => "/home" },
		fs: {
			exists: async (path: string) =>
				Object.keys(files).some((file) => file.startsWith(path)),
			read: async (path: string) => files[path],
			list: async (directory: string) =>
				Object.keys(files)
					.filter((file) => file.startsWith(`${directory}/`))
					.map((file) => ({ name: file.slice(directory.length + 1) })),
		},
		agent: {
			list: async () => [
				{ id: "b", type: "browser" },
				{ id: "r", type: "reviewer" },
			],
		},
		session: { cwd: async () => "/project" },
	} as unknown as EngineInterface;
	const sent: TurnStepInput[] = [];
	// biome-ignore lint/correctness/useYield: stub for the stream beneath
	const next = async function* (input: TurnStepInput) {
		sent.push(input);
		return {} as TurnStepResult;
	};
	const base = {
		effort: "high",
		messageCount: 1,
		model: "claude-sonnet-5-5",
	} as const;

	const browser = { ...base, agentId: "b" } as TurnStepInput;
	await runStep(step, engine, browser, next);
	expect(sent.at(-1)).toBe(browser);

	const reviewer = { ...base, agentId: "r" } as TurnStepInput;
	await runStep(step, engine, reviewer, next);
	expect(sent.at(-1)).toEqual({ ...reviewer, effort: "low" });
});

const NOTICE_CONFIG = configFile({
	inject: [{ skill: "mode-thinker" }],
	system: [
		{ file: "/home/prompts/wiki.md", name: "wiki" },
		{ shell: "echo hi", name: "greeting" },
		{ file: "/home/prompts/style.txt", name: "style", model: ["haiku"] },
	],
});

function noticeEngine(
	config: string,
	state: Map<string, unknown>,
	session: { turns: number },
	appended: string[][] = [],
) {
	return {
		state: {
			get: async (ref: { key: string }) => ({ value: state.get(ref.key) }),
			set: async (ref: { key: string }, value: unknown) => {
				state.set(ref.key, value);
			},
		},
		session: {
			turns: async () => session.turns,
			cwd: async () => "/project",
			root: async () => "/project",
			append: async (args: { message: { content: { text: string }[] } }) => {
				appended.push(args.message.content.map((block) => block.text));
			},
			model: async () => "claude-opus-5-5",
		},
		env: { get: async () => "/home" },
		fs: fsWith(() => config),
	} as unknown as EngineInterface;
}

async function submitText(
	engine: EngineInterface,
	text: string,
): Promise<PromptSubmitResult> {
	const submit = hooks().get("prompt.submit") as SubmitHook;
	return submit(
		engine,
		{ text, wait: false, origin: { kind: "composer" } },
		async (input) => ({ text: input.text, context: input.context }),
	);
}

test("the first turn records the active system rule names beside the skills", async () => {
	const state = new Map<string, unknown>();
	await submitText(noticeEngine(NOTICE_CONFIG, state, { turns: 0 }), "hello");
	expect(state.get("pending")).toEqual({
		skills: ["mode-thinker"],
		system: ["wiki", "greeting"],
	});
});

test("a system-only notice is recorded when no skill applies", async () => {
	const state = new Map<string, unknown>();
	await submitText(
		noticeEngine(
			configFile({
				system: [{ file: "/home/prompts/wiki.md", name: "wiki" }],
			}),
			state,
			{ turns: 0 },
		),
		"hello",
	);
	expect(state.get("pending")).toEqual({ skills: [], system: ["wiki"] });
});

test("a noLog system rule is left out of the notice", async () => {
	const config = configFile({
		system: [
			{ shell: "echo hi", name: "greeting" },
			{ shell: "echo quiet", name: "quiet", noLog: true },
		],
	});
	const state = new Map<string, unknown>();
	await submitText(noticeEngine(config, state, { turns: 0 }), "hello");
	expect(state.get("pending")).toEqual({ skills: [], system: ["greeting"] });

	const quietOnly = new Map<string, unknown>([["pending", "stale"]]);
	await submitText(
		noticeEngine(
			configFile({
				system: [{ shell: "echo quiet", name: "quiet", noLog: true }],
			}),
			quietOnly,
			{ turns: 0 },
		),
		"hi",
	);
	expect(quietOnly.get("pending")).toBeNull();
});

test("no notice is recorded when nothing applies", async () => {
	const state = new Map<string, unknown>([["pending", "stale"]]);
	await submitText(
		noticeEngine(
			configFile({
				system: [{ shell: "echo", name: "e", model: ["haiku"] }],
			}),
			state,
			{ turns: 0 },
		),
		"hi",
	);
	expect(state.get("pending")).toBeNull();
});

test("system names are noticed only on the first turn and after compaction", async () => {
	const state = new Map<string, unknown>();
	const session = { turns: 3 };
	const engine = noticeEngine(NOTICE_CONFIG, state, session);
	await submitText(engine, "later");
	expect(state.get("pending")).toBeNull();

	const compact = hooks().get("session.compact") as CompactHook;
	await compact(engine, { trigger: "manual", messages: [] }, async () => ({
		messages: [],
	}));
	await submitText(engine, "after compaction");
	expect(state.get("pending")).toEqual({
		skills: ["mode-thinker"],
		system: ["wiki", "greeting"],
	});
	await submitText(engine, "once only");
	expect(state.get("pending")).toBeNull();
});

/** A main-thread step; the compaction tests need nothing of the response. */
async function mainStep(engine: EngineInterface): Promise<void> {
	const event = { turnId: "turn", index: 1, model: "claude-opus-5-5" };
	await runStep(
		hooks().get("turn.step") as StepHook,
		engine,
		event as TurnStepInput,
		// biome-ignore lint/correctness/useYield: stub for the stream beneath
		async function* () {
			return {} as TurnStepResult;
		},
	);
}

test("a turn that goes on after compaction gets the skills back once, and the next prompt only the notice", async () => {
	const state = new Map<string, unknown>();
	const appended: string[][] = [];
	const engine = noticeEngine(NOTICE_CONFIG, state, { turns: 3 }, appended);
	const compact = hooks().get("session.compact") as CompactHook;
	await mainStep(engine);
	expect(appended).toEqual([]);

	await compact(engine, { trigger: "auto", messages: [] }, async () => ({
		messages: [],
	}));
	await mainStep(engine);
	await mainStep(engine);
	expect(appended.map(skillNames)).toEqual([["mode-thinker"]]);

	const submitted = await submitText(engine, "next prompt");
	expect(submitted.context).toEqual([]);
	expect(state.get("pending")).toEqual({
		skills: ["mode-thinker"],
		system: ["wiki", "greeting"],
	});
	await submitText(engine, "once only");
	expect(state.get("pending")).toBeNull();
});

test("skills that fail to load after compaction are retried", async () => {
	const state = new Map<string, unknown>([["compacted", "pending"]]);
	const broken = configFile({ inject: [{ skill: "missing" }] });
	await expect(
		mainStep(noticeEngine(broken, state, { turns: 3 })),
	).rejects.toThrow("Unknown skill: missing");
	expect(state.get("compacted")).toBe("pending");
});

test("a compaction that leaves the main conversation alone changes nothing", async () => {
	const compact = hooks().get("session.compact") as CompactHook;
	const compacted: SessionCompactResult = { messages: [] };
	const skipped: SessionCompactResult = { skip: "off" };
	const cases: [SessionCompactInput, SessionCompactResult][] = [
		[{ trigger: "auto", agentId: "agent", messages: [] }, compacted],
		[{ trigger: "precompute", messages: [] }, compacted],
		[{ trigger: "auto", messages: [] }, skipped],
		[{ trigger: "manual", messages: [] }, skipped],
	];
	for (const [event, answer] of cases) {
		const state = new Map<string, unknown>();
		const engine = noticeEngine(NOTICE_CONFIG, state, { turns: 3 });
		expect(await compact(engine, event, async () => answer)).toBe(answer);
		expect(state.size).toBe(0);
	}
});

test("session.append binds the system names to the injected row", async () => {
	const registered = hooks();
	const submit = registered.get("prompt.submit") as SubmitHook;
	const append = registered.get("session.append") as AppendHook;
	const state = new Map<string, unknown>();
	const engine = noticeEngine(NOTICE_CONFIG, state, { turns: 0 });
	await submit(
		engine,
		{ text: "hi", wait: false, origin: { kind: "composer" } },
		async (input) => ({ text: input.text }),
	);
	await append(engine, promptRow("first"), async (input) => ({
		uuid: input.uuid,
		message: input.message,
	}));
	expect(state.get("injections")).toEqual([
		{ uuid: "first", skills: ["mode-thinker"], system: ["wiki", "greeting"] },
	]);
});

test("user rows list auto-applied skills and system prompts on separate lines", async () => {
	const render = hooks().get("ui.render") as RenderHook;
	const originalFactory = Object.getOwnPropertyDescriptor(globalThis, "h");
	Object.defineProperty(globalThis, "h", {
		configurable: true,
		value: jsxFactory,
	});
	const row = { original: true };
	const line = (text: string) => ({
		tag: "Text",
		props: { dimColor: true },
		children: [
			text.slice(0, text.indexOf(": ") + 2),
			text.slice(text.indexOf(": ") + 2),
		],
	});
	const rendered = async (injection: Record<string, unknown>) =>
		render(
			{
				state: { get: async () => ({ value: [injection] }) },
				ui: { resolve: () => ({ Box: "Box", Text: "Text" }) },
			} as unknown as EngineInterface,
			{ surface: "terminal", requestId: "first", props: { text: "hi" } },
			async () => row,
		);
	const box = (...lines: unknown[]) => ({
		tag: "Box",
		props: { flexDirection: "column" },
		children: [row, ...lines],
	});
	try {
		expect(
			await rendered({ uuid: "first", skills: [], system: ["x", "y"] }),
		).toEqual(box(line("Auto-applied system prompts: x, y")));
		expect(
			await rendered({ uuid: "first", skills: ["a", "b"], system: ["x", "y"] }),
		).toEqual(
			box(
				line("Auto-applied skills: a, b"),
				line("Auto-applied system prompts: x, y"),
			),
		);
		expect(
			await rendered({ uuid: "first", skills: ["a"], system: [] }),
		).toEqual(box(line("Auto-applied skills: a")));
		expect(await rendered({ uuid: "first", skills: ["a"] })).toEqual(
			box(line("Auto-applied skills: a")),
		);
	} finally {
		if (originalFactory === undefined) Reflect.deleteProperty(globalThis, "h");
		else Object.defineProperty(globalThis, "h", originalFactory);
	}
});

test("turn.step throws on an invalid subagent effort entry", async () => {
	const step = hooks().get("turn.step") as StepHook;
	for (const effort of [
		{ sonnet: { enabled: true, effort: "turbo" } },
		{ sonnet: { enabled: true } },
		{ gpt: { enabled: true, effort: "low" } },
	]) {
		const engine = {
			env: { get: async () => "/home" },
			fs: {
				exists: async (path: string) => path === CONFIG_PATH,
				read: async () => configFile({ subagent: { effort } }),
			},
		} as unknown as EngineInterface;
		const event = {
			effort: "high",
			messageCount: 1,
			model: "claude-sonnet-5-5",
			agentId: "a",
		} as TurnStepInput;
		await expect(
			runStep(step, engine, event, async function* (input) {
				yield* [] as never[];
				return input as unknown as TurnStepResult;
			}),
		).rejects.toThrow(CONFIG_PATH);
	}
});
