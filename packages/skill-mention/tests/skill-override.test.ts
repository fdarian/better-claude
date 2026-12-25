import { describe, expect, test } from "bun:test";

import type { DiscoveredSkill } from "@repo/skills";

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
} from "../hooks/skill-override";

function skill(
	name: string,
	disableModelInvocation: boolean,
	allowInvocationByName = false,
): DiscoveredSkill {
	return {
		name,
		directory: `/s/${name}`,
		body: "B",
		disableModelInvocation,
		allowInvocationByName,
		model: undefined,
		effort: undefined,
		fork: false,
		agent: undefined,
	};
}

const REJECTION =
	"Skill use-opus-plan cannot be used with Skill tool due to disable-model-invocation. Ask the user to run /use-opus-plan themselves — it cannot be invoked via the Skill tool. Do not replicate this skill's workflow by other means — it is reserved for explicit user invocation.";

describe("speaksForUser", () => {
	test.each(["composer", "bridge", "sdk", "peer"])("accepts %p", (kind) => {
		expect(speaksForUser({ kind })).toBe(true);
	});

	test.each([
		"task-notification",
		"scheduled",
		"peer-send-message",
		"coordinator",
		"projects-relay",
		"plugin",
	])("rejects %p", (kind) => {
		expect(speaksForUser({ kind })).toBe(false);
	});
});

describe("skillToolName", () => {
	test("strips one leading slash and whitespace", () => {
		expect(skillToolName(" /use-opus-plan ")).toBe("use-opus-plan");
		expect(skillToolName("use-opus-plan")).toBe("use-opus-plan");
		expect(skillToolName("//x")).toBe("/x");
	});
});

describe("skillsToNote", () => {
	const skills = [skill("open", false), skill("closed", true)];

	test("keeps a user-only skill typed by the user", () => {
		expect(
			skillsToNote("try /closed now", skills, true).map((s) => s.name),
		).toEqual(["open", "closed"]);
	});

	test("drops a user-only skill without whitespace around the name", () => {
		expect(
			skillsToNote("try /closed, now", skills, true).map((s) => s.name),
		).toEqual(["open"]);
	});

	test("drops a user-only skill when the prompt is not the user's", () => {
		expect(
			skillsToNote("try /closed now", skills, false).map((s) => s.name),
		).toEqual(["open"]);
	});

	test("keeps a skill that allows invocation by name, whoever wrote the prompt", () => {
		expect(
			skillsToNote(
				"try /by-name, now",
				[skill("by-name", true, true)],
				false,
			).map((s) => s.name),
		).toEqual(["by-name"]);
	});

	test("keeps a user-only skill a peer session passes on from the user", () => {
		const relayed =
			'Another Claude session sent a message:\n<cross-session-message from="local_x" from-name="y">\nrun /closed on the PR\n</cross-session-message>';

		expect(
			skillsToNote(relayed, skills, speaksForUser({ kind: "peer" })).map(
				(s) => s.name,
			),
		).toEqual(["open", "closed"]);
	});
});

describe("userOnlyNames", () => {
	test("lists only disable-model-invocation skills", () => {
		expect(
			userOnlyNames([skill("open", false), skill("closed", true)]),
		).toEqual(["closed"]);
	});
});

describe("addTypedSkills", () => {
	test("appends new names after the existing ones", () => {
		expect(addTypedSkills(["a"], ["b", "c"])).toEqual(["a", "b", "c"]);
	});

	test("keeps each name once", () => {
		expect(addTypedSkills(["a", "b"], ["b", "a", "c", "c"])).toEqual([
			"a",
			"b",
			"c",
		]);
	});

	test("adding nothing keeps the list", () => {
		expect(addTypedSkills(["a"], [])).toEqual(["a"]);
	});
});

describe("removeTypedSkill", () => {
	test("drops the name and keeps the others", () => {
		expect(removeTypedSkill(["a", "b", "c"], "b")).toEqual(["a", "c"]);
	});

	test("ignores a name that is not there", () => {
		expect(removeTypedSkill(["a"], "z")).toEqual(["a"]);
	});
});

describe("isAllowedTypedSkill", () => {
	test("allows a typed skill on the main thread, with or without a slash", () => {
		expect(isAllowedTypedSkill({ skill: "closed" }, ["closed"])).toBe(true);
		expect(isAllowedTypedSkill({ skill: "/closed" }, ["closed"])).toBe(true);
	});

	test("rejects a subagent call", () => {
		expect(
			isAllowedTypedSkill({ skill: "closed", agentId: "a1" }, ["closed"]),
		).toBe(false);
	});

	test("rejects a skill that was not typed, or no allowance", () => {
		expect(isAllowedTypedSkill({ skill: "other" }, ["closed"])).toBe(false);
		expect(isAllowedTypedSkill({ skill: "closed" }, [])).toBe(false);
		expect(isAllowedTypedSkill({ skill: "closed" }, undefined)).toBe(false);
	});
});

describe("isModelInvocationRejection", () => {
	test("matches the Skill tool's own error", () => {
		expect(isModelInvocationRejection({ isError: true, text: REJECTION })).toBe(
			true,
		);
	});

	test("ignores other errors and successful results", () => {
		expect(
			isModelInvocationRejection({ isError: true, text: "Unknown skill: x" }),
		).toBe(false);
		expect(isModelInvocationRejection({ text: REJECTION })).toBe(false);
	});
});

describe("run settings", () => {
	const run = (model?: string, effort?: string) => ({
		...skill("s", true),
		model,
		effort,
	});

	test("inherit and absent are no override", () => {
		expect(skillModel(run("inherit"))).toBeUndefined();
		expect(skillModel(run())).toBeUndefined();
		expect(skillModel(run("opus"))).toBe("opus");
	});

	test("effort takes a level and rejects anything else", () => {
		expect(skillEffort(run(undefined, "xhigh"))).toBe("xhigh");
		expect(skillEffort(run())).toBeUndefined();
		expect(() => skillEffort(run(undefined, "7"))).toThrow(/effort: 7/);
	});

	test("a fork takes an Agent alias and rejects a full model id", () => {
		expect(forkModel(run("opus"))).toBe("opus");
		expect(forkModel(run("inherit"))).toBeUndefined();
		expect(() => forkModel(run("claude-opus-5-5"))).toThrow(
			/model: claude-opus-5-5/,
		);
	});
});
