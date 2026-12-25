export type SkillDocument = {
	directory: string;
	entryName: string;
	content: string;
};

export type DiscoveredSkill = {
	name: string;
	directory: string;
	body: string;
	disableModelInvocation: boolean;
	allowInvocationByName: boolean;
	model: string | undefined;
	effort: string | undefined;
	fork: boolean;
	agent: string | undefined;
};

const MARKER_CHARACTER = /[\p{L}\p{N}._/\\:-]/u;
const NAME_CHARACTER = /[\p{L}\p{N}_-]/u;

function isMarkerCharacter(character: string | undefined): boolean {
	return character !== undefined && MARKER_CHARACTER.test(character);
}

function isNameCharacter(character: string | undefined): boolean {
	return character !== undefined && NAME_CHARACTER.test(character);
}

function continuesMarker(text: string, position: number): boolean {
	const character = text[position];
	if (character === undefined) {
		return false;
	}

	if (isNameCharacter(character) || character === "/" || character === "\\") {
		return true;
	}

	if (character === "." || character === ":") {
		return isNameCharacter(text[position + 1]);
	}

	return false;
}

function scalarValue(value: string): string {
	const trimmed = value.trim();
	const first = trimmed[0];
	const last = trimmed.at(-1);

	if (
		trimmed.length >= 2 &&
		((first === '"' && last === '"') || (first === "'" && last === "'"))
	) {
		return trimmed.slice(1, -1).trim();
	}

	return trimmed;
}

function frontmatterScalars(
	lines: readonly string[],
	closingLine: number,
): ReadonlyMap<string, string> {
	const scalars = new Map<string, string>();
	for (let index = 1; index < closingLine; index += 1) {
		const match = /^([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/u.exec(lines[index] ?? "");
		if (match?.[1] === undefined || match[2] === undefined) {
			continue;
		}

		const value = scalarValue(match[2]);
		if (value !== "" && !scalars.has(match[1])) {
			scalars.set(match[1], value);
		}
	}

	return scalars;
}

function skillFromDocument(
	document: SkillDocument,
): DiscoveredSkill | undefined {
	const lines = document.content.split(/\r?\n/);
	const firstLine = lines[0]?.replace(/^\uFEFF/, "");
	const hasFrontmatter = firstLine?.trim() === "---";
	let closingLine = -1;

	if (hasFrontmatter) {
		for (let index = 1; index < lines.length; index += 1) {
			if (lines[index]?.trim() === "---") {
				closingLine = index;
				break;
			}
		}
	}

	const scalars = frontmatterScalars(lines, closingLine);

	const name = scalars.get("name") || document.entryName.trim();
	if (name === "") {
		return undefined;
	}

	const body =
		closingLine >= 0
			? lines
					.slice(closingLine + 1)
					.join("\n")
					.trim()
			: document.content.trim();

	return {
		name,
		directory: document.directory,
		body,
		disableModelInvocation: scalars.get("disable-model-invocation") === "true",
		allowInvocationByName: scalars.get("allow-invocation-by-name") === "true",
		model: scalars.get("model"),
		effort: scalars.get("effort"),
		fork: scalars.get("context") === "fork",
		agent: scalars.get("agent"),
	};
}

export function discoverSkills(
	documents: readonly SkillDocument[],
): ReadonlyMap<string, DiscoveredSkill> {
	const skills = new Map<string, DiscoveredSkill>();

	for (const document of documents) {
		const skill = skillFromDocument(document);
		if (skill !== undefined) {
			skills.set(skill.name, skill);
		}
	}

	return skills;
}

function markerNameAt(
	text: string,
	position: number,
	names: readonly string[],
	options: { matchesLeadingCommand: boolean },
): string | undefined {
	// Skipped by default: in a typed prompt Claude Code itself runs a leading /skill as a slash command.
	if (position === 0 && !options.matchesLeadingCommand) {
		return undefined;
	}

	const preceding = text[position - 1];
	if (position > 0 && isMarkerCharacter(preceding)) {
		return undefined;
	}

	for (const name of names) {
		if (!text.startsWith(name, position + 1)) {
			continue;
		}

		if (continuesMarker(text, position + 1 + name.length)) {
			continue;
		}

		return name;
	}

	return undefined;
}

type Range = { start: number; end: number };

const OPENING_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;

function openingFence(line: string): string | undefined {
	const match = OPENING_FENCE.exec(line);
	const fence = match?.[1];
	const info = match?.[2];
	if (fence === undefined || info === undefined) {
		return undefined;
	}

	// An info string with a backtick makes the line an inline span, not a fence.
	if (fence.startsWith("`") && info.includes("`")) {
		return undefined;
	}

	return fence;
}

function closesFence(line: string, fence: string): boolean {
	const closing = CLOSING_FENCE.exec(line)?.[1];
	if (closing === undefined) {
		return false;
	}

	return closing[0] === fence[0] && closing.length >= fence.length;
}

function backtickRunEnd(text: string, start: number, limit: number): number {
	let end = start;
	while (end < limit && text[end] === "`") {
		end += 1;
	}

	return end;
}

function inlineCodeRanges(
	text: string,
	from: number,
	to: number,
	ranges: Range[],
): void {
	let cursor = from;

	while (cursor < to) {
		const openStart = text.indexOf("`", cursor);
		if (openStart < 0 || openStart >= to) {
			return;
		}

		const openEnd = backtickRunEnd(text, openStart, to);
		const length = openEnd - openStart;
		let search = openEnd;
		let closeEnd = -1;

		while (search < to) {
			const runStart = text.indexOf("`", search);
			if (runStart < 0 || runStart >= to) {
				break;
			}

			const runEnd = backtickRunEnd(text, runStart, to);
			if (runEnd - runStart === length) {
				closeEnd = runEnd;
				break;
			}

			search = runEnd;
		}

		if (closeEnd < 0) {
			cursor = openEnd;
			continue;
		}

		ranges.push({ start: openStart, end: closeEnd });
		cursor = closeEnd;
	}
}

function codeRanges(text: string): Range[] {
	const ranges: Range[] = [];
	let proseStart = 0;
	let fence: string | undefined;
	let fenceStart = 0;
	let lineStart = 0;

	while (lineStart < text.length) {
		const newline = text.indexOf("\n", lineStart);
		const lineEnd = newline < 0 ? text.length : newline;
		const line = text.slice(lineStart, lineEnd).replace(/\r$/u, "");
		const nextStart = newline < 0 ? text.length : newline + 1;

		if (fence === undefined) {
			const opening = openingFence(line);
			if (opening !== undefined) {
				inlineCodeRanges(text, proseStart, lineStart, ranges);
				fence = opening;
				fenceStart = lineStart;
			}
		} else if (closesFence(line, fence)) {
			ranges.push({ start: fenceStart, end: nextStart });
			fence = undefined;
			proseStart = nextStart;
		}

		lineStart = nextStart;
	}

	if (fence === undefined) {
		inlineCodeRanges(text, proseStart, text.length, ranges);
	} else {
		ranges.push({ start: fenceStart, end: text.length });
	}

	return ranges;
}

export function matchedSkillNames(
	text: string,
	skills: ReadonlyMap<string, DiscoveredSkill>,
	options: { matchesLeadingCommand: boolean },
): readonly string[] {
	const names = Array.from(skills.keys())
		.filter((name) => name.length > 0 && !/\s/u.test(name))
		.sort((left, right) => right.length - left.length);
	const excluded = codeRanges(text);
	const matchedNames = new Set<string>();
	let cursor = 0;

	while (cursor < text.length) {
		const markerPosition = text.indexOf("/", cursor);
		if (markerPosition < 0) {
			break;
		}

		const name = excluded.some(
			(range) => markerPosition >= range.start && markerPosition < range.end,
		)
			? undefined
			: markerNameAt(text, markerPosition, names, options);
		if (name === undefined) {
			cursor = markerPosition + 1;
			continue;
		}

		matchedNames.add(name);
		cursor = markerPosition + name.length + 1;
	}

	return Array.from(matchedNames);
}

// Mirrors the Skill tool's own "typed this turn" check (Claude Code 2.1.309 and
// 2.1.312), which is stricter than matchedSkillNames: the tool rejects a
// disable-model-invocation skill unless /name has whitespace on both sides.
export function isTypedForSkillTool(text: string, name: string): boolean {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

	return new RegExp(`(?<!\\S)/${escaped}(?=$|\\s)`, "u").test(text);
}

export function skillMentionNote(skills: readonly DiscoveredSkill[]): string {
	return [
		"<skill-mention>",
		"The user mentioned these skills, now available to the Skill tool:",
		...skills.map((skill) => `- ${skill.name}`),
		"</skill-mention>",
	].join("\n");
}

export function skillContextBlock(skill: DiscoveredSkill): string {
	return `<skill name="${skill.name}">
Base directory for this skill: ${skill.directory}

${skill.body}
</skill>`;
}
