// biome-ignore-all lint/suspicious/noTemplateCurlyInString: ${VAR} is the literal skill placeholder syntax
export type ShellRunResult = { exitCode: number; output: string };

export type ShellInjectionOptions = {
	skillDirectory: string;
	projectDirectory: string;
	run: (command: string) => Promise<ShellRunResult>;
};

export type ExpandedShellInjections = {
	body: string;
	failedCommands: readonly string[];
};

type Segment =
	| { kind: "text"; text: string }
	| { kind: "command"; command: string };

const INLINE_COMMAND = /(^|\s)!`([^`]+)`/gu;
const FENCE_OPEN = "```!";
const FENCE_CLOSE = "```";

// Exit 1 is a normal result for grep-like commands, as in Claude Code.
const LAST_NORMAL_EXIT_CODE = 1;

function segmentsOf(body: string): Segment[] {
	const segments: Segment[] = [];
	const lines = body.split("\n");
	let text = "";

	const flushText = () => {
		if (text !== "") {
			segments.push({ kind: "text", text });
			text = "";
		}
	};

	let index = 0;
	while (index < lines.length) {
		const line = lines[index] as string;
		const isLast = index === lines.length - 1;

		if (line.trimEnd() === FENCE_OPEN) {
			let closing = index + 1;
			while (
				closing < lines.length &&
				(lines[closing] as string).trimEnd() !== FENCE_CLOSE
			) {
				closing += 1;
			}

			if (closing < lines.length) {
				flushText();
				segments.push({
					kind: "command",
					command: lines.slice(index + 1, closing).join("\n"),
				});
				index = closing + 1;
				if (index < lines.length) {
					text += "\n";
				}
				continue;
			}
		}

		let cursor = 0;
		for (const match of line.matchAll(INLINE_COMMAND)) {
			const leading = match[1] as string;
			const command = match[2] as string;
			text += line.slice(cursor, match.index + leading.length);
			flushText();
			segments.push({ kind: "command", command });
			cursor = match.index + match[0].length;
		}
		text += line.slice(cursor);
		if (!isLast) {
			text += "\n";
		}
		index += 1;
	}

	flushText();
	return segments;
}

function failureText(command: string, reason: string, output: string): string {
	const header = `[command failed (${reason}): ${command}]`;
	return output === "" ? header : `${header}\n${output}`;
}

export async function expandShellInjections(
	body: string,
	options: ShellInjectionOptions,
): Promise<ExpandedShellInjections> {
	const substituted = body
		.replaceAll("${CLAUDE_SKILL_DIR}", () => options.skillDirectory)
		.replaceAll("${CLAUDE_PROJECT_DIR}", () => options.projectDirectory);
	const failedCommands: string[] = [];
	let expanded = "";

	for (const segment of segmentsOf(substituted)) {
		if (segment.kind === "text") {
			expanded += segment.text;
			continue;
		}

		try {
			const result = await options.run(segment.command);
			const output = result.output.trimEnd();
			if (result.exitCode <= LAST_NORMAL_EXIT_CODE) {
				expanded += output;
				continue;
			}

			failedCommands.push(segment.command);
			expanded += failureText(
				segment.command,
				`exit ${result.exitCode}`,
				output,
			);
		} catch (error) {
			failedCommands.push(segment.command);
			expanded += failureText(
				segment.command,
				error instanceof Error ? error.message : String(error),
				"",
			);
		}
	}

	return { body: expanded, failedCommands };
}
