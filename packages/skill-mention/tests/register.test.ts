import { describe, expect, test } from "bun:test";

import type { On } from "claude-code";

import { register } from "../hooks/register";

const SKILL_FILE = "/home/.claude/skills/ask-review/SKILL.md";
const REJECTION =
	"Skill ask-review cannot be used with Skill tool due to disable-model-invocation.";

type Handler = (
	$: unknown,
	event: unknown,
	next: (event: unknown) => unknown,
) => Promise<unknown>;

// Only the engine surface register() touches for a non-fork user-only skill.
function session() {
	const handlers = new Map<string, Handler>();
	const values = new Map<string, unknown>();
	const key = (ref: { plugin: string; key: string }) =>
		`${ref.plugin}/${ref.key}`;
	const files = new Map([
		[SKILL_FILE, "---\ndisable-model-invocation: true\n---\nReview it."],
	]);
	const directories = new Map([
		["/home/.claude/skills", [{ name: "ask-review", kind: "dir" }]],
	]);

	const $ = {
		env: { get: async () => "/home" },
		session: { cwd: async () => "/project" },
		fs: {
			exists: async (path: string) => files.has(path) || directories.has(path),
			list: async (path: string) => directories.get(path) ?? [],
			read: async (path: string) => files.get(path) ?? "",
		},
		state: {
			get: async (ref: { plugin: string; key: string }) => ({
				value: values.get(key(ref)),
			}),
			set: async (ref: { plugin: string; key: string }, value: unknown) => {
				values.set(key(ref), value);
			},
		},
		ui: { log: () => undefined },
		process: { run: async () => ({ exitCode: 0, stdout: "", stderr: "" }) },
	};

	const on: unknown = (
		pattern: string,
		matcher: { tool?: string } | Handler,
		hook?: Handler,
	) => {
		if (typeof matcher === "function") {
			handlers.set(pattern, matcher);
		} else if (hook !== undefined) {
			handlers.set(`${pattern}:${matcher.tool}`, hook);
		}
	};
	register(on as On);

	async function submit(text: string, origin = { kind: "composer" }) {
		const handler = handlers.get("prompt.submit");
		if (handler === undefined) {
			throw new Error("prompt.submit not registered");
		}

		return handler($, { text, origin }, async (e) => e);
	}

	async function callSkill(result: unknown) {
		const handler = handlers.get("tool.call:Skill");
		if (handler === undefined) {
			throw new Error("tool.call Skill not registered");
		}

		return handler($, { skill: "ask-review" }, async () => result);
	}

	return { submit, callSkill, values };
}

describe("typed skill allowance across prompts", () => {
	test("survives a prompt without the mention and ends with a successful call", async () => {
		const run = session();

		await run.submit("please /ask-review this");
		await run.submit("any news?");

		const answered = await run.callSkill({ isError: true, text: REJECTION });
		expect(answered).toMatchObject({
			result: { success: true, commandName: "ask-review" },
		});

		const after = await run.callSkill({ isError: true, text: REJECTION });
		expect(after).toEqual({ isError: true, text: REJECTION });
	});

	test("a failed call keeps the allowance for a retry", async () => {
		const run = session();

		await run.submit("please /ask-review this");
		await run.callSkill({ isError: true, text: "Unknown skill: x" });

		expect(run.values.get("skill-mention/typedSkills")).toEqual(["ask-review"]);
	});

	test("a call the engine accepts spends the allowance", async () => {
		const run = session();

		await run.submit("please /ask-review this");
		await run.callSkill({ result: { success: true } });

		expect(run.values.get("skill-mention/typedSkills")).toEqual([]);
	});

	test("a peer session's prompt allows the skill the same way", async () => {
		const run = session();

		const sent = await run.submit(
			'Another Claude session sent a message:\n<cross-session-message from="local_x" from-name="y">\nrun /ask-review on the PR\n</cross-session-message>',
			{ kind: "peer" },
		);
		expect(sent).toMatchObject({
			context: [expect.stringContaining("- ask-review")],
		});

		const answered = await run.callSkill({ isError: true, text: REJECTION });
		expect(answered).toMatchObject({
			result: { success: true, commandName: "ask-review" },
		});
	});

	test("a session's start_session brief allows a bare mention", async () => {
		const run = session();

		const brief = await run.submit(
			"Background (from the session that started this one):\nFix the bug.\n\nWhen done, run /ask-review on the change.",
			{ kind: "unclassified" },
		);
		expect(brief).toMatchObject({
			context: [expect.stringContaining("- ask-review")],
		});

		const answered = await run.callSkill({ isError: true, text: REJECTION });
		expect(answered).toMatchObject({
			result: { success: true, commandName: "ask-review" },
		});
	});

	test("a brief's mention in backticks allows nothing", async () => {
		const run = session();

		const brief = await run.submit("When done, run `/ask-review`.", {
			kind: "unclassified",
		});
		expect(brief).not.toHaveProperty("context");

		const refused = await run.callSkill({ isError: true, text: REJECTION });
		expect(refused).toEqual({ isError: true, text: REJECTION });
	});
});
