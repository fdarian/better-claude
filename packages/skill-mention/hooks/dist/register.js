// ../../common/skills/src/shell-injection.ts
const INLINE_COMMAND = /(^|\s)!`([^`]+)`/gu;
const FENCE_OPEN = "```!";
const FENCE_CLOSE = "```";
const LAST_NORMAL_EXIT_CODE = 1;
function segmentsOf(body) {
	const segments = [];
	const lines = body.split("\n");
	let text = "";
	const flushText = () => {
		if (text !== "") {
			segments.push({
				kind: "text",
				text
			});
			text = "";
		}
	};
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		const isLast = index === lines.length - 1;
		if (line.trimEnd() === FENCE_OPEN) {
			let closing = index + 1;
			while (closing < lines.length && lines[closing].trimEnd() !== FENCE_CLOSE) closing += 1;
			if (closing < lines.length) {
				flushText();
				segments.push({
					kind: "command",
					command: lines.slice(index + 1, closing).join("\n")
				});
				index = closing + 1;
				if (index < lines.length) text += "\n";
				continue;
			}
		}
		let cursor = 0;
		for (const match of line.matchAll(INLINE_COMMAND)) {
			const leading = match[1];
			const command = match[2];
			text += line.slice(cursor, match.index + leading.length);
			flushText();
			segments.push({
				kind: "command",
				command
			});
			cursor = match.index + match[0].length;
		}
		text += line.slice(cursor);
		if (!isLast) text += "\n";
		index += 1;
	}
	flushText();
	return segments;
}
function failureText(command, reason, output) {
	const header = `[command failed (${reason}): ${command}]`;
	return output === "" ? header : `${header}\n${output}`;
}
async function expandShellInjections(body, options) {
	const substituted = body.replaceAll("${CLAUDE_SKILL_DIR}", () => options.skillDirectory).replaceAll("${CLAUDE_PROJECT_DIR}", () => options.projectDirectory);
	const failedCommands = [];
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
			expanded += failureText(segment.command, `exit ${result.exitCode}`, output);
		} catch (error) {
			failedCommands.push(segment.command);
			expanded += failureText(segment.command, error instanceof Error ? error.message : String(error), "");
		}
	}
	return {
		body: expanded,
		failedCommands
	};
}
// ../../common/skills/src/skill-arguments.ts
function substituteArguments(body, args) {
	const given = args === void 0 || args.trim() === "" ? void 0 : args;
	if (body.includes("$ARGUMENTS")) return body.replaceAll("$ARGUMENTS", given === void 0 ? "" : given);
	return given === void 0 ? body : `${body}\n\nARGUMENTS: ${given}`;
}
// ../../common/skills/src/skill-mention.ts
const MARKER_CHARACTER = /[\p{L}\p{N}._/\\:-]/u;
const NAME_CHARACTER = /[\p{L}\p{N}_-]/u;
function isMarkerCharacter(character) {
	return character !== void 0 && MARKER_CHARACTER.test(character);
}
function isNameCharacter(character) {
	return character !== void 0 && NAME_CHARACTER.test(character);
}
function continuesMarker(text, position) {
	const character = text[position];
	if (character === void 0) return false;
	if (isNameCharacter(character) || character === "/" || character === "\\") return true;
	if (character === "." || character === ":") return isNameCharacter(text[position + 1]);
	return false;
}
function scalarValue(value) {
	const trimmed = value.trim();
	const first = trimmed[0];
	const last = trimmed.at(-1);
	if (trimmed.length >= 2 && (first === "\"" && last === "\"" || first === "'" && last === "'")) return trimmed.slice(1, -1).trim();
	return trimmed;
}
function frontmatterScalars(lines, closingLine) {
	const scalars = /* @__PURE__ */ new Map();
	for (let index = 1; index < closingLine; index += 1) {
		const match = /^([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/u.exec(lines[index] ?? "");
		if (match?.[1] === void 0 || match[2] === void 0) continue;
		const value = scalarValue(match[2]);
		if (value !== "" && !scalars.has(match[1])) scalars.set(match[1], value);
	}
	return scalars;
}
function skillFromDocument(document) {
	const lines = document.content.split(/\r?\n/);
	const hasFrontmatter = (lines[0]?.replace(/^\uFEFF/, ""))?.trim() === "---";
	let closingLine = -1;
	if (hasFrontmatter) {
		for (let index = 1; index < lines.length; index += 1) if (lines[index]?.trim() === "---") {
			closingLine = index;
			break;
		}
	}
	const scalars = frontmatterScalars(lines, closingLine);
	const name = scalars.get("name") || document.entryName.trim();
	if (name === "") return;
	const body = closingLine >= 0 ? lines.slice(closingLine + 1).join("\n").trim() : document.content.trim();
	return {
		name,
		directory: document.directory,
		body,
		disableModelInvocation: scalars.get("disable-model-invocation") === "true",
		allowInvocationByName: scalars.get("allow-invocation-by-name") === "true",
		model: scalars.get("model"),
		effort: scalars.get("effort"),
		fork: scalars.get("context") === "fork",
		agent: scalars.get("agent")
	};
}
function discoverSkills(documents) {
	const skills = /* @__PURE__ */ new Map();
	for (const document of documents) {
		const skill = skillFromDocument(document);
		if (skill !== void 0) skills.set(skill.name, skill);
	}
	return skills;
}
function markerNameAt(text, position, names, options) {
	if (position === 0 && !options.matchesLeadingCommand) return;
	const preceding = text[position - 1];
	if (position > 0 && isMarkerCharacter(preceding)) return;
	for (const name of names) {
		if (!text.startsWith(name, position + 1)) continue;
		if (continuesMarker(text, position + 1 + name.length)) continue;
		return name;
	}
}
const OPENING_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;
function openingFence(line) {
	const match = OPENING_FENCE.exec(line);
	const fence = match?.[1];
	const info = match?.[2];
	if (fence === void 0 || info === void 0) return;
	if (fence.startsWith("`") && info.includes("`")) return;
	return fence;
}
function closesFence(line, fence) {
	const closing = CLOSING_FENCE.exec(line)?.[1];
	if (closing === void 0) return false;
	return closing[0] === fence[0] && closing.length >= fence.length;
}
function backtickRunEnd(text, start, limit) {
	let end = start;
	while (end < limit && text[end] === "`") end += 1;
	return end;
}
function inlineCodeRanges(text, from, to, ranges) {
	let cursor = from;
	while (cursor < to) {
		const openStart = text.indexOf("`", cursor);
		if (openStart < 0 || openStart >= to) return;
		const openEnd = backtickRunEnd(text, openStart, to);
		const length = openEnd - openStart;
		let search = openEnd;
		let closeEnd = -1;
		while (search < to) {
			const runStart = text.indexOf("`", search);
			if (runStart < 0 || runStart >= to) break;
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
		ranges.push({
			start: openStart,
			end: closeEnd
		});
		cursor = closeEnd;
	}
}
function codeRanges(text) {
	const ranges = [];
	let proseStart = 0;
	let fence;
	let fenceStart = 0;
	let lineStart = 0;
	while (lineStart < text.length) {
		const newline = text.indexOf("\n", lineStart);
		const lineEnd = newline < 0 ? text.length : newline;
		const line = text.slice(lineStart, lineEnd).replace(/\r$/u, "");
		const nextStart = newline < 0 ? text.length : newline + 1;
		if (fence === void 0) {
			const opening = openingFence(line);
			if (opening !== void 0) {
				inlineCodeRanges(text, proseStart, lineStart, ranges);
				fence = opening;
				fenceStart = lineStart;
			}
		} else if (closesFence(line, fence)) {
			ranges.push({
				start: fenceStart,
				end: nextStart
			});
			fence = void 0;
			proseStart = nextStart;
		}
		lineStart = nextStart;
	}
	if (fence === void 0) inlineCodeRanges(text, proseStart, text.length, ranges);
	else ranges.push({
		start: fenceStart,
		end: text.length
	});
	return ranges;
}
function matchedSkillNames(text, skills, options) {
	const names = Array.from(skills.keys()).filter((name) => name.length > 0 && !/\s/u.test(name)).sort((left, right) => right.length - left.length);
	const excluded = codeRanges(text);
	const matchedNames = /* @__PURE__ */ new Set();
	let cursor = 0;
	while (cursor < text.length) {
		const markerPosition = text.indexOf("/", cursor);
		if (markerPosition < 0) break;
		const name = excluded.some((range) => markerPosition >= range.start && markerPosition < range.end) ? void 0 : markerNameAt(text, markerPosition, names, options);
		if (name === void 0) {
			cursor = markerPosition + 1;
			continue;
		}
		matchedNames.add(name);
		cursor = markerPosition + name.length + 1;
	}
	return Array.from(matchedNames);
}
function isTypedForSkillTool(text, name) {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
	return new RegExp(`(?<!\\S)/${escaped}(?=$|\\s)`, "u").test(text);
}
function skillMentionNote(skills) {
	return [
		"<skill-mention>",
		"The user mentioned these skills, now available to the Skill tool:",
		...skills.map((skill) => `- ${skill.name}`),
		"</skill-mention>"
	].join("\n");
}
function skillContextBlock(skill) {
	return `<skill name="${skill.name}">
Base directory for this skill: ${skill.directory}

${skill.body}
</skill>`;
}
// ../../common/skills/src/skill-files.ts
function childPath(directory, child) {
	return directory.endsWith("/") ? `${directory}${child}` : `${directory}/${child}`;
}
async function documentAt(fileSystem, directory, entryName) {
	const path = childPath(childPath(directory, entryName), "SKILL.md");
	if (!await fileSystem.exists(path)) return;
	return {
		directory: childPath(directory, entryName),
		entryName,
		content: await fileSystem.read(path)
	};
}
async function documentsAt(fileSystem, directory) {
	if (!await fileSystem.exists(directory)) return [];
	const entries = await fileSystem.list(directory);
	return (await Promise.all(entries.filter((entry) => entry.kind !== "file").map((entry) => documentAt(fileSystem, directory, entry.name)))).filter((document) => document !== void 0);
}
// ../../common/skills/src/plugin-skills.ts
function isObject(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
async function readJson(fileSystem, path) {
	if (!await fileSystem.exists(path)) return;
	return JSON.parse(await fileSystem.read(path));
}
function enabledPluginKeys(settings) {
	const enabled = settings.enabledPlugins;
	if (!isObject(enabled)) return [];
	return Object.keys(enabled).filter((key) => enabled[key] === true);
}
async function installedRoot(fileSystem, installed, key) {
	if (!isObject(installed) || !isObject(installed.plugins)) return;
	const installs = installed.plugins[key];
	if (!Array.isArray(installs)) return;
	for (const install of installs) if (isObject(install) && typeof install.installPath === "string" && await fileSystem.exists(install.installPath)) return install.installPath;
}
function expandHome(path, home) {
	if (path === "~") return home;
	return path.startsWith("~/") ? childPath(home, path.slice(2)) : path;
}
function directorySourcePath(entry, home) {
	if (!isObject(entry) || !isObject(entry.source) || entry.source.source !== "directory" || typeof entry.source.path !== "string") return;
	return expandHome(entry.source.path, home);
}
function marketplaceDirectoryFor(knownMarketplaces, settings, marketplaceName, home) {
	const known = isObject(knownMarketplaces) ? directorySourcePath(knownMarketplaces[marketplaceName], home) : void 0;
	if (known !== void 0) return known;
	return isObject(settings.extraKnownMarketplaces) ? directorySourcePath(settings.extraKnownMarketplaces[marketplaceName], home) : void 0;
}
async function marketplaceRoot(fileSystem, knownMarketplaces, settings, pluginName, marketplaceName, home) {
	const marketplaceDirectory = marketplaceDirectoryFor(knownMarketplaces, settings, marketplaceName, home);
	if (marketplaceDirectory === void 0) return;
	const manifest = await readJson(fileSystem, childPath(marketplaceDirectory, ".claude-plugin/marketplace.json"));
	if (!isObject(manifest) || !Array.isArray(manifest.plugins)) return;
	const entry = manifest.plugins.find((candidate) => isObject(candidate) && candidate.name === pluginName);
	if (!isObject(entry) || typeof entry.source !== "string") return;
	const relative = entry.source.replace(/^\.\/?/, "").replace(/\/+$/, "");
	const root = relative === "" ? marketplaceDirectory : childPath(marketplaceDirectory, relative);
	return await fileSystem.exists(root) ? root : void 0;
}
async function pluginSkillsFor(fileSystem, settings, installed, knownMarketplaces, key, home) {
	const separator = key.lastIndexOf("@");
	if (separator <= 0 || separator === key.length - 1) return [];
	const pluginName = key.slice(0, separator);
	const root = await marketplaceRoot(fileSystem, knownMarketplaces, settings, pluginName, key.slice(separator + 1), home) ?? await installedRoot(fileSystem, installed, key);
	if (root === void 0) return [];
	const documents = await documentsAt(fileSystem, childPath(root, "skills"));
	return Array.from(discoverSkills(documents).values()).map((skill) => ({
		...skill,
		name: `${pluginName}:${skill.name}`
	}));
}
async function discoverPluginSkills(fileSystem, home) {
	const settings = await readJson(fileSystem, childPath(home, ".claude/settings.json"));
	if (!isObject(settings)) return /* @__PURE__ */ new Map();
	const installed = await readJson(fileSystem, childPath(home, ".claude/plugins/installed_plugins.json"));
	const knownMarketplaces = await readJson(fileSystem, childPath(home, ".claude/plugins/known_marketplaces.json"));
	const skills = await Promise.all(enabledPluginKeys(settings).map((key) => pluginSkillsFor(fileSystem, settings, installed, knownMarketplaces, key, home)));
	return new Map(skills.flat().map((skill) => [skill.name, skill]));
}
// ../../common/skills/src/skills.ts
const SKILLS_DIRECTORY = ".claude/skills";
async function skillDocuments(fileSystem, home, cwd) {
	const directories = Array.from(/* @__PURE__ */ new Set([childPath(home, SKILLS_DIRECTORY), childPath(cwd, SKILLS_DIRECTORY)]));
	return (await Promise.all(directories.map((directory) => documentsAt(fileSystem, directory)))).flat();
}
/** Later sources win: plugin skills, then the user's, then the project's. */
async function discoverAllSkills(fileSystem, home, cwd) {
	return new Map([...await discoverPluginSkills(fileSystem, home), ...discoverSkills(await skillDocuments(fileSystem, home, cwd))]);
}
// hooks/skill-override.ts
const USER_VOICE_ORIGINS = [
	"composer",
	"bridge",
	"sdk",
	"peer"
];
function speaksForUser(origin) {
	return USER_VOICE_ORIGINS.includes(origin.kind);
}
function skillToolName(skill) {
	const trimmed = skill.trim();
	return trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
}
function skillsToNote(text, skills, forUser) {
	return skills.filter((skill) => !skill.disableModelInvocation || skill.allowInvocationByName || forUser && isTypedForSkillTool(text, skill.name));
}
function userOnlyNames(skills) {
	return skills.filter((skill) => skill.disableModelInvocation).map((skill) => skill.name);
}
function addTypedSkills(existing, names) {
	return [.../* @__PURE__ */ new Set([...existing, ...names])];
}
function removeTypedSkill(existing, name) {
	return existing.filter((typed) => typed !== name);
}
function isAllowedTypedSkill(call, allowed) {
	return call.agentId === void 0 && allowed !== void 0 && allowed.includes(skillToolName(call.skill));
}
function isModelInvocationRejection(result) {
	return result.isError === true && result.text !== void 0 && result.text.includes("due to disable-model-invocation");
}
const AGENT_MODELS = [
	"sonnet",
	"opus",
	"haiku",
	"fable"
];
const EFFORTS = [
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
];
function oneOf(allowed, value) {
	return allowed.find((candidate) => candidate === value);
}
function skillModel(skill) {
	return skill.model === "inherit" ? void 0 : skill.model;
}
function skillEffort(skill) {
	if (skill.effort === void 0) return;
	const effort = oneOf(EFFORTS, skill.effort);
	if (effort === void 0) throw new Error(`Skill ${skill.name} sets effort: ${skill.effort}, expected one of ${EFFORTS.join(", ")}`);
	return effort;
}
function forkModel(skill) {
	const model = skillModel(skill);
	if (model === void 0) return;
	const alias = oneOf(AGENT_MODELS, model);
	if (alias === void 0) throw new Error(`Skill ${skill.name} sets model: ${model}, but a forked skill runs through the Agent tool, which takes ${AGENT_MODELS.join(", ")}`);
	return alias;
}
// hooks/register.ts
const COMMAND_TIMEOUT_MS = 12e4;
async function skillsAt(home, cwd, fileSystem) {
	if (home === void 0 || home === "") throw new Error("skill-mention requires HOME");
	return discoverAllSkills(fileSystem, home, cwd);
}
async function allSkills($) {
	return skillsAt(await $.env.get("HOME"), await $.session.cwd(), {
		exists: (path) => $.fs.exists(path),
		list: (path) => $.fs.list(path),
		read: (path) => $.fs.read(path)
	});
}
async function mentionedSkills($, text, options) {
	const skills = await allSkills($);
	return matchedSkillNames(text, skills, options).map((name) => {
		const skill = skills.get(name);
		if (skill === void 0) throw new Error(`Missing discovered skill: ${name}`);
		return skill;
	});
}
async function expandedBody($, skill) {
	const cwd = await $.session.cwd();
	return (await expandShellInjections(skill.body, {
		skillDirectory: skill.directory,
		projectDirectory: cwd,
		run: async (command) => {
			const result = await $.process.run([
				"bash",
				"-c",
				command
			], {
				cwd,
				timeoutMs: COMMAND_TIMEOUT_MS
			});
			return {
				exitCode: result.exitCode,
				output: result.stdout + result.stderr
			};
		}
	})).body;
}
const typedSkills = {
	plugin: "skill-mention",
	key: "typedSkills"
};
const notedSkills = {
	plugin: "skill-mention",
	key: "notedSkills"
};
const skillTurn = {
	plugin: "skill-mention",
	key: "skillTurn"
};
async function forgetTypedSkill($, name) {
	const typed = (await $.state.get(typedSkills)).value ?? [];
	await $.state.set(typedSkills, removeTypedSkill(typed, name));
}
function register(on) {
	on("prompt.submit", async ($, event, next) => {
		const forUser = speaksForUser(event.origin);
		let skills = [];
		try {
			if (event.text.includes("/")) skills = skillsToNote(event.text, await mentionedSkills($, event.text, { matchesLeadingCommand: false }), forUser);
		} catch {
			return next(event);
		}
		if (forUser) {
			const typed = (await $.state.get(typedSkills)).value ?? [];
			await $.state.set(typedSkills, addTypedSkills(typed, userOnlyNames(skills)));
			await $.state.set(skillTurn, {});
		}
		const noted = (await $.state.get(notedSkills)).value ?? [];
		const fresh = skills.filter((skill) => !noted.includes(skill.name));
		if (fresh.length === 0) return next(event);
		await $.state.set(notedSkills, [...noted, ...fresh.map((skill) => skill.name)]);
		$.ui.log(`noted skills: ${fresh.map((skill) => skill.name).join(", ")}; allowed: ${userOnlyNames(skills).join(", ")}; origin: ${event.origin.kind}`, { to: "debug" });
		return next({
			...event,
			context: [...event.context ?? [], skillMentionNote(fresh)]
		});
	});
	on("tool.call", { tool: "Skill" }, async ($, event, next) => {
		const isTyped = isAllowedTypedSkill(event, (await $.state.get(typedSkills)).value);
		const name = skillToolName(event.skill);
		const result = await next(event);
		if (!isModelInvocationRejection(result)) {
			if (isTyped && !result.isError) await forgetTypedSkill($, name);
			return result;
		}
		const skill = (await allSkills($)).get(name);
		if (skill === void 0) {
			if (isTyped) throw new Error(`Missing discovered skill: ${name}`);
			return result;
		}
		if (!isTyped && !skill.allowInvocationByName) return result;
		$.ui.log(`answered Skill(${name}): ${isTyped ? "named by a prompt from the user" : "allow-invocation-by-name"}`, { to: "debug" });
		const body = substituteArguments(await expandedBody($, skill), event.args);
		try {
			const effort = skillEffort(skill);
			if (!skill.fork) {
				if (event.agentId === void 0) await $.state.set(skillTurn, {
					model: skillModel(skill),
					effort
				});
				if (isTyped) await forgetTypedSkill($, name);
				return {
					result: {
						success: true,
						commandName: name
					},
					context: [skillContextBlock({
						...skill,
						body
					})]
				};
			}
			const agent = await $.tool.call({
				tool: "Agent",
				description: `/${name}`,
				prompt: skillContextBlock({
					...skill,
					body
				}),
				subagent_type: skill.agent,
				model: forkModel(skill),
				effort
			});
			if (agent.deny !== void 0) return {
				isError: true,
				text: agent.deny
			};
			if (agent.isError || agent.text === void 0 || !("agentId" in agent.result)) throw new Error(agent.text ?? `Forked skill ${name} returned no answer`);
			if (isTyped) await forgetTypedSkill($, name);
			return { result: {
				success: true,
				commandName: name,
				status: "forked",
				agentId: agent.result.agentId,
				result: agent.text
			} };
		} catch (error) {
			return {
				isError: true,
				text: error instanceof Error ? error.message : String(error)
			};
		}
	});
	on("turn.step", async function* ($, event, next) {
		if (event.agentId !== void 0) return yield* next(event);
		const run = (await $.state.get(skillTurn)).value;
		if (run === void 0 || run.model === void 0 && run.effort === void 0) return yield* next(event);
		return yield* next({
			...event,
			model: run.model === void 0 ? event.model : run.model,
			effort: run.effort === void 0 ? event.effort : run.effort
		});
	});
	on("tool.call", { tool: "Agent" }, async ($, event, next) => {
		if (!event.prompt.includes("/")) return next(event);
		let blocks;
		try {
			const skills = await mentionedSkills($, event.prompt, { matchesLeadingCommand: true });
			blocks = await Promise.all(skills.map(async (skill) => skillContextBlock({
				...skill,
				body: await expandedBody($, skill)
			})));
		} catch {
			return next(event);
		}
		if (blocks.length === 0) return next(event);
		return next({
			...event,
			prompt: [event.prompt, ...blocks].join("\n\n")
		});
	});
}
export { register };
