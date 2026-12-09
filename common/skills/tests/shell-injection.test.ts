// biome-ignore-all lint/suspicious/noTemplateCurlyInString: ${VAR} is the literal skill placeholder syntax
import { describe, expect, test } from "bun:test";

import {
	expandShellInjections,
	type ShellRunResult,
} from "../src/shell-injection";

function options(
	run: (command: string) => Promise<ShellRunResult>,
	commands: string[] = [],
) {
	return {
		skillDirectory: "/skills/demo",
		projectDirectory: "/project",
		run: (command: string) => {
			commands.push(command);
			return run(command);
		},
	};
}

const echo = (command: string) =>
	Promise.resolve({ exitCode: 0, output: `out(${command})\n\n` });

describe("expandShellInjections", () => {
	test("substitutes skill and project directories", async () => {
		const result = await expandShellInjections(
			"a ${CLAUDE_SKILL_DIR}/x ${CLAUDE_PROJECT_DIR}",
			options(echo),
		);

		expect(result.body).toBe("a /skills/demo/x /project");
		expect(result.failedCommands).toEqual([]);
	});

	test("substitutes directories inside commands before running them", async () => {
		const commands: string[] = [];
		await expandShellInjections(
			"!`cat ${CLAUDE_SKILL_DIR}/f`",
			options(echo, commands),
		);

		expect(commands).toEqual(["cat /skills/demo/f"]);
	});

	test("expands an inline command at line start and after whitespace", async () => {
		const result = await expandShellInjections(
			"!`one`\nthen !`two` and\t!`three`.",
			options(echo),
		);

		expect(result.body).toBe("out(one)\nthen out(two) and\tout(three).");
	});

	test("leaves an inline command that follows a non-whitespace character", async () => {
		const commands: string[] = [];
		const result = await expandShellInjections(
			"KEY=!`cmd` and (!`cmd`)",
			options(echo, commands),
		);

		expect(result.body).toBe("KEY=!`cmd` and (!`cmd`)");
		expect(commands).toEqual([]);
	});

	test("replaces a fenced block with the output of its multi-line command", async () => {
		const commands: string[] = [];
		const result = await expandShellInjections(
			"before\n```!\necho a\necho b\n```\nafter",
			options(echo, commands),
		);

		expect(commands).toEqual(["echo a\necho b"]);
		expect(result.body).toBe("before\nout(echo a\necho b)\nafter");
	});

	test("leaves an unclosed fenced block literal", async () => {
		const commands: string[] = [];
		const result = await expandShellInjections(
			"```!\necho a",
			options(echo, commands),
		);

		expect(result.body).toBe("```!\necho a");
		expect(commands).toEqual([]);
	});

	test("does not treat an ordinary fence as a command", async () => {
		const commands: string[] = [];
		const body = "```sh\necho a\n```";
		const result = await expandShellInjections(body, options(echo, commands));

		expect(result.body).toBe(body);
		expect(commands).toEqual([]);
	});

	test("runs commands sequentially in document order", async () => {
		const events: string[] = [];
		await expandShellInjections(
			"!`a` !`b`\n```!\nc\n```",
			options(async (command) => {
				events.push(`start ${command}`);
				await Bun.sleep(command === "a" ? 20 : 0);
				events.push(`end ${command}`);
				return { exitCode: 0, output: "" };
			}),
		);

		expect(events).toEqual([
			"start a",
			"end a",
			"start b",
			"end b",
			"start c",
			"end c",
		]);
	});

	test("treats exit 1 as a normal result", async () => {
		const result = await expandShellInjections(
			"x !`grep`",
			options(() => Promise.resolve({ exitCode: 1, output: "none" })),
		);

		expect(result.body).toBe("x none");
		expect(result.failedCommands).toEqual([]);
	});

	test("replaces a command that exits 2 or more and reports it", async () => {
		const result = await expandShellInjections(
			"x !`bad`\ny !`ok`",
			options((command) =>
				Promise.resolve(
					command === "bad"
						? { exitCode: 127, output: "not found\n" }
						: { exitCode: 0, output: "fine" },
				),
			),
		);

		expect(result.body).toBe(
			"x [command failed (exit 127): bad]\nnot found\ny fine",
		);
		expect(result.failedCommands).toEqual(["bad"]);
	});

	test("omits the output line when a failed command printed nothing", async () => {
		const result = await expandShellInjections(
			"!`bad`",
			options(() => Promise.resolve({ exitCode: 2, output: "" })),
		);

		expect(result.body).toBe("[command failed (exit 2): bad]");
	});

	test("replaces a rejected command with the error message and keeps going", async () => {
		const result = await expandShellInjections(
			"!`slow` !`ok`",
			options((command) =>
				command === "slow"
					? Promise.reject(new Error("timed out"))
					: Promise.resolve({ exitCode: 0, output: "fine" }),
			),
		);

		expect(result.body).toBe("[command failed (timed out): slow] fine");
		expect(result.failedCommands).toEqual(["slow"]);
	});

	test("does not re-scan inserted output", async () => {
		const commands: string[] = [];
		const result = await expandShellInjections(
			"!`first`",
			options(
				() =>
					Promise.resolve({
						exitCode: 0,
						output: "!`second` ${CLAUDE_SKILL_DIR}",
					}),
				commands,
			),
		);

		expect(result.body).toBe("!`second` ${CLAUDE_SKILL_DIR}");
		expect(commands).toEqual(["first"]);
	});
});
