import { type DiscoveredSkill, isTypedForSkillTool } from "@repo/skills";

// peer: another session of the user's, passing on their instructions.
// unclassified: what the desktop app injects with no person stamped on it,
// which is how the brief of a session another one started (start_session,
// hand_off_to_session) arrives; it also covers the app's own event messages.
const USER_VOICE_ORIGINS: readonly string[] = [
	"composer",
	"bridge",
	"sdk",
	"peer",
	"unclassified",
];

export function speaksForUser(origin: { kind: string }): boolean {
	return USER_VOICE_ORIGINS.includes(origin.kind);
}

export function skillToolName(skill: string): string {
	const trimmed = skill.trim();

	return trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
}

// A user-only skill is noted only when the Skill tool would accept it, which
// takes a prompt that speaks for the user with /name set apart by whitespace.
export function skillsToNote(
	text: string,
	skills: readonly DiscoveredSkill[],
	forUser: boolean,
): readonly DiscoveredSkill[] {
	return skills.filter(
		(skill) =>
			!skill.disableModelInvocation ||
			(forUser && isTypedForSkillTool(text, skill.name)),
	);
}

export function userOnlyNames(
	skills: readonly DiscoveredSkill[],
): readonly string[] {
	return skills
		.filter((skill) => skill.disableModelInvocation)
		.map((skill) => skill.name);
}

export function addTypedSkills(
	existing: readonly string[],
	names: readonly string[],
): string[] {
	return [...new Set([...existing, ...names])];
}

export function removeTypedSkill(
	existing: readonly string[],
	name: string,
): string[] {
	return existing.filter((typed) => typed !== name);
}

export function isAllowedTypedSkill(
	call: { agentId?: string; skill: string },
	allowed: readonly string[] | undefined,
): boolean {
	return (
		call.agentId === undefined &&
		allowed !== undefined &&
		allowed.includes(skillToolName(call.skill))
	);
}

export function isModelInvocationRejection(result: {
	isError?: true;
	text?: string;
}): boolean {
	return (
		result.isError === true &&
		result.text !== undefined &&
		result.text.includes("due to disable-model-invocation")
	);
}

const AGENT_MODELS = ["sonnet", "opus", "haiku", "fable"] as const;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export type AgentModel = (typeof AGENT_MODELS)[number];
export type Effort = (typeof EFFORTS)[number];

function oneOf<T extends string>(
	allowed: readonly T[],
	value: string,
): T | undefined {
	return allowed.find((candidate) => candidate === value);
}

type RunSettings = Pick<DiscoveredSkill, "name" | "model" | "effort">;

// `inherit` and an absent key are no override.
export function skillModel(skill: RunSettings): string | undefined {
	return skill.model === "inherit" ? undefined : skill.model;
}

// Throws on a value the tools would not take, so the caller can say so
// instead of running the skill with other settings than it asked for.
export function skillEffort(skill: RunSettings): Effort | undefined {
	if (skill.effort === undefined) {
		return undefined;
	}

	const effort = oneOf(EFFORTS, skill.effort);
	if (effort === undefined) {
		throw new Error(
			`Skill ${skill.name} sets effort: ${skill.effort}, expected one of ${EFFORTS.join(", ")}`,
		);
	}

	return effort;
}

// The Agent tool takes an alias, not a full model id.
export function forkModel(skill: RunSettings): AgentModel | undefined {
	const model = skillModel(skill);
	if (model === undefined) {
		return undefined;
	}

	const alias = oneOf(AGENT_MODELS, model);
	if (alias === undefined) {
		throw new Error(
			`Skill ${skill.name} sets model: ${model}, but a forked skill runs through the Agent tool, which takes ${AGENT_MODELS.join(", ")}`,
		);
	}

	return alias;
}
