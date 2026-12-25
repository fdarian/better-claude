import {
	type DiscoveredSkill,
	discoverAllSkills,
	expandShellInjections,
	type FileSystem,
	matchedSkillNames,
	skillContextBlock,
	skillMentionNote,
	substituteArguments,
} from "@repo/skills";
import type { EngineInterface, On } from "claude-code";

import {
	addTypedSkills,
	forkModel,
	isAllowedTypedSkill,
	isModelInvocationRejection,
	removeTypedSkill,
	skillEffort,
	skillModel,
	skillsToNote,
	skillToolName,
	speaksForUser,
	userOnlyNames,
} from "./skill-override";

const COMMAND_TIMEOUT_MS = 120_000;

async function skillsAt(
	home: string | undefined,
	cwd: string,
	fileSystem: FileSystem,
): Promise<ReadonlyMap<string, DiscoveredSkill>> {
	if (home === undefined || home === "") {
		throw new Error("skill-mention requires HOME");
	}

	return discoverAllSkills(fileSystem, home, cwd);
}

async function allSkills(
	$: EngineInterface,
): Promise<ReadonlyMap<string, DiscoveredSkill>> {
	return skillsAt(await $.env.get("HOME"), await $.session.cwd(), {
		exists: (path) => $.fs.exists(path),
		list: (path) => $.fs.list(path),
		read: (path) => $.fs.read(path),
	});
}

async function mentionedSkills(
	$: EngineInterface,
	text: string,
	options: { matchesLeadingCommand: boolean },
): Promise<readonly DiscoveredSkill[]> {
	const skills = await allSkills($);

	return matchedSkillNames(text, skills, options).map((name) => {
		const skill = skills.get(name);
		if (skill === undefined) {
			throw new Error(`Missing discovered skill: ${name}`);
		}

		return skill;
	});
}

async function expandedBody(
	$: EngineInterface,
	skill: DiscoveredSkill,
): Promise<string> {
	const cwd = await $.session.cwd();
	const expanded = await expandShellInjections(skill.body, {
		skillDirectory: skill.directory,
		projectDirectory: cwd,
		run: async (command) => {
			const result = await $.process.run(["bash", "-c", command], {
				cwd,
				timeoutMs: COMMAND_TIMEOUT_MS,
			});

			return {
				exitCode: result.exitCode,
				output: result.stdout + result.stderr,
			};
		},
	});

	return expanded.body;
}

const typedSkills = { plugin: "skill-mention", key: "typedSkills" } as const;
const notedSkills = { plugin: "skill-mention", key: "notedSkills" } as const;
const skillTurn = { plugin: "skill-mention", key: "skillTurn" } as const;

// Reads again instead of reusing the list from the start of the call: a fork
// runs long enough for a prompt to add names meanwhile.
async function forgetTypedSkill(
	$: EngineInterface,
	name: string,
): Promise<void> {
	const typed = (await $.state.get(typedSkills)).value ?? [];
	await $.state.set(typedSkills, removeTypedSkill(typed, name));
}

export function register(on: On): void {
	// The Skill tool rejects a disable-model-invocation skill, so a user-only
	// skill named by a prompt that speaks for the user is let through by the
	// tool.call hook below, which needs the allowance recorded here. It lasts
	// until a Skill call uses it, since the model may reach the call only after
	// a later prompt.
	on("prompt.submit", async ($, event, next) => {
		const forUser = speaksForUser(event.origin);

		let skills: readonly DiscoveredSkill[] = [];
		try {
			if (event.text.includes("/")) {
				skills = skillsToNote(
					event.text,
					await mentionedSkills($, event.text, {
						matchesLeadingCommand: false,
					}),
					forUser,
				);
			}
		} catch {
			return next(event);
		}

		// Added to, never replaced: a later prompt without the mention must not
		// take back an allowance the model has not used yet.
		if (forUser) {
			const typed = (await $.state.get(typedSkills)).value ?? [];
			await $.state.set(
				typedSkills,
				addTypedSkills(typed, userOnlyNames(skills)),
			);
			await $.state.set(skillTurn, {});
		}

		// A skill noted once stays in the conversation, so a later mention only
		// needs the allowance above.
		const noted = (await $.state.get(notedSkills)).value ?? [];
		const fresh = skills.filter((skill) => !noted.includes(skill.name));
		if (fresh.length === 0) {
			return next(event);
		}

		await $.state.set(notedSkills, [
			...noted,
			...fresh.map((skill) => skill.name),
		]);
		$.ui.log(
			`noted skills: ${fresh.map((skill) => skill.name).join(", ")}; allowed: ${userOnlyNames(skills).join(", ")}; origin: ${event.origin.kind}`,
			{ to: "debug" },
		);

		return next({
			...event,
			context: [...(event.context ?? []), skillMentionNote(fresh)],
		});
	});

	// The engine's own check refuses a user-only skill in these calls, so the
	// real tool runs first and is replaced only when it rejects for that reason.
	on("tool.call", { tool: "Skill" }, async ($, event, next) => {
		const allowed = (await $.state.get(typedSkills)).value;
		const isTyped = isAllowedTypedSkill(event, allowed);
		const name = skillToolName(event.skill);
		const result = await next(event);
		if (!isModelInvocationRejection(result)) {
			// The engine took the skill itself; only an error leaves it for a retry.
			if (isTyped && !result.isError) {
				await forgetTypedSkill($, name);
			}

			return result;
		}

		const skill = (await allSkills($)).get(name);
		if (skill === undefined) {
			if (isTyped) {
				throw new Error(`Missing discovered skill: ${name}`);
			}

			return result;
		}

		if (!isTyped && !skill.allowInvocationByName) {
			return result;
		}

		$.ui.log(
			`answered Skill(${name}): ${isTyped ? "named by a prompt from the user" : "allow-invocation-by-name"}`,
			{ to: "debug" },
		);

		const body = substituteArguments(await expandedBody($, skill), event.args);
		try {
			const effort = skillEffort(skill);
			if (!skill.fork) {
				// skillTurn steers the main thread, so a subagent's call must not set it.
				if (event.agentId === undefined) {
					await $.state.set(skillTurn, {
						model: skillModel(skill),
						effort,
					});
				}
				if (isTyped) {
					await forgetTypedSkill($, name);
				}

				return {
					result: { success: true, commandName: name },
					context: [skillContextBlock({ ...skill, body })],
				};
			}

			const agent = await $.tool.call({
				tool: "Agent",
				description: `/${name}`,
				prompt: skillContextBlock({ ...skill, body }),
				subagent_type: skill.agent,
				model: forkModel(skill),
				effort,
			});

			if (agent.deny !== undefined) {
				return { isError: true, text: agent.deny };
			}

			if (
				agent.isError ||
				agent.text === undefined ||
				!("agentId" in agent.result)
			) {
				throw new Error(
					agent.text ?? `Forked skill ${name} returned no answer`,
				);
			}

			if (isTyped) {
				await forgetTypedSkill($, name);
			}

			return {
				result: {
					success: true,
					commandName: name,
					status: "forked",
					agentId: agent.result.agentId,
					result: agent.text,
				},
			};
		} catch (error) {
			return {
				isError: true,
				text: error instanceof Error ? error.message : String(error),
			};
		}
	});

	// A skill's model and effort hold for the rest of the turn, as they do when
	// the Skill tool runs it; the next user prompt clears them.
	on("turn.step", async function* ($, event, next) {
		if (event.agentId !== undefined) {
			return yield* next(event);
		}

		const run = (await $.state.get(skillTurn)).value;
		if (
			run === undefined ||
			(run.model === undefined && run.effort === undefined)
		) {
			return yield* next(event);
		}

		return yield* next({
			...event,
			model: run.model === undefined ? event.model : run.model,
			effort: run.effort === undefined ? event.effort : run.effort,
		});
	});

	// Subagent prompts never pass through prompt.submit, and a subagent has no
	// hidden-context channel, so the skill blocks go into the prompt itself.
	on("tool.call", { tool: "Agent" }, async ($, event, next) => {
		if (!event.prompt.includes("/")) {
			return next(event);
		}

		let blocks: string[];
		try {
			const skills = await mentionedSkills($, event.prompt, {
				matchesLeadingCommand: true,
			});
			blocks = await Promise.all(
				skills.map(async (skill) =>
					skillContextBlock({ ...skill, body: await expandedBody($, skill) }),
				),
			);
		} catch {
			return next(event);
		}

		if (blocks.length === 0) {
			return next(event);
		}

		return next({
			...event,
			prompt: [event.prompt, ...blocks].join("\n\n"),
		});
	});
}
