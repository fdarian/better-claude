import { describe, expect, test } from "bun:test";

import {
	type DiscoveredSkill,
	discoverSkills,
	isTypedForSkillTool,
	matchedSkillNames,
	skillContextBlock,
	skillMentionNote,
} from "../src/skill-mention";

describe("discoverSkills", () => {
	test("uses frontmatter names and removes frontmatter from the body", () => {
		const skills = discoverSkills([
			{
				directory: "/home/.claude/skills/fallback-name",
				entryName: "fallback-name",
				content:
					"---\nname: named-skill\ndescription: test\n---\n\nInstructions.",
			},
		]);

		expect(skills.get("named-skill")).toEqual({
			name: "named-skill",
			directory: "/home/.claude/skills/fallback-name",
			body: "Instructions.",
			disableModelInvocation: false,
			allowInvocationByName: false,
			model: undefined,
			effort: undefined,
			fork: false,
			agent: undefined,
		});
	});

	test("falls back to the skill directory when name is absent", () => {
		const skills = discoverSkills([
			{
				directory: "/home/.claude/skills/directory-name",
				entryName: "directory-name",
				content: "---\ndescription: test\n---\nBody.",
			},
		]);

		expect(skills.get("directory-name")).toEqual({
			name: "directory-name",
			directory: "/home/.claude/skills/directory-name",
			body: "Body.",
			disableModelInvocation: false,
			allowInvocationByName: false,
			model: undefined,
			effort: undefined,
			fork: false,
			agent: undefined,
		});
	});

	test("lets the project document override a same-named global document", () => {
		const skills = discoverSkills([
			{
				directory: "/home/.claude/skills/shared",
				entryName: "shared",
				content: "---\nname: shared\n---\nGlobal.",
			},
			{
				directory: "/project/.claude/skills/project-shared",
				entryName: "project-shared",
				content: "---\nname: shared\n---\nProject.",
			},
		]);

		expect(skills.get("shared")).toEqual({
			name: "shared",
			directory: "/project/.claude/skills/project-shared",
			body: "Project.",
			disableModelInvocation: false,
			allowInvocationByName: false,
			model: undefined,
			effort: undefined,
			fork: false,
			agent: undefined,
		});
	});
});

describe("disable-model-invocation", () => {
	test("is read from frontmatter, whatever the key order", () => {
		const skills = discoverSkills([
			{
				directory: "/s/user-only",
				entryName: "user-only",
				content:
					"---\ndisable-model-invocation: true\nname: user-only\n---\nBody.",
			},
			{
				directory: "/s/explicit-false",
				entryName: "explicit-false",
				content:
					"---\nname: explicit-false\ndisable-model-invocation: false\n---\nBody.",
			},
		]);

		expect(skills.get("user-only")?.disableModelInvocation).toBe(true);
		expect(skills.get("explicit-false")?.disableModelInvocation).toBe(false);
	});
});

describe("allow-invocation-by-name", () => {
	test("is on only when frontmatter says true", () => {
		const skills = discoverSkills([
			{
				directory: "/s/by-name",
				entryName: "by-name",
				content:
					"---\ndisable-model-invocation: true\nallow-invocation-by-name: true\n---\nBody.",
			},
			{
				directory: "/s/locked",
				entryName: "locked",
				content: "---\ndisable-model-invocation: true\n---\nBody.",
			},
		]);

		expect(skills.get("by-name")?.allowInvocationByName).toBe(true);
		expect(skills.get("locked")?.allowInvocationByName).toBe(false);
	});
});

describe("run settings in frontmatter", () => {
	test("reads model, effort, context and agent", () => {
		const skills = discoverSkills([
			{
				directory: "/s/forked",
				entryName: "forked",
				content:
					"---\nname: forked\nmodel: opus\neffort: high\ncontext: fork\nagent: Explore\n---\nBody.",
			},
			{
				directory: "/s/plain",
				entryName: "plain",
				content: "---\nname: plain\nmodel:\n---\nBody.",
			},
		]);

		expect(skills.get("forked")).toMatchObject({
			model: "opus",
			effort: "high",
			fork: true,
			agent: "Explore",
		});
		expect(skills.get("plain")).toMatchObject({
			model: undefined,
			effort: undefined,
			fork: false,
			agent: undefined,
		});
	});
});

describe("matchedSkillNames", () => {
	test("matches known mid-prompt markers and deduplicates names", () => {
		const skills = discoverSkills([
			{
				directory: "/project/.claude/skills/review",
				entryName: "review",
				content: "---\nname: review\n---\nReview body.",
			},
		]);
		const text = "Use /review then /review and /unknown";

		expect(
			matchedSkillNames(text, skills, { matchesLeadingCommand: false }),
		).toEqual(["review"]);
		expect(text).toBe("Use /review then /review and /unknown");
	});

	test("does not match a leading marker", () => {
		const skills = discoverSkills([
			{
				directory: "/project/.claude/skills/review",
				entryName: "review",
				content: "---\nname: review\n---\nReview body.",
			},
		]);

		expect(
			matchedSkillNames("/review", skills, { matchesLeadingCommand: false }),
		).toEqual([]);
	});

	test("matches a leading marker only when the caller opts in", () => {
		const skills = discoverSkills([
			{
				directory: "/project/.claude/skills/mode-thinker",
				entryName: "mode-thinker",
				content: "---\nname: mode-thinker\n---\nMode body.",
			},
		]);
		const text = "/mode-thinker\n\nx";

		expect(
			matchedSkillNames(text, skills, { matchesLeadingCommand: true }),
		).toEqual(["mode-thinker"]);
		expect(
			matchedSkillNames(text, skills, { matchesLeadingCommand: false }),
		).toEqual([]);
	});

	test("does not match file-like markers that extend a known name", () => {
		const skills = discoverSkills([
			{
				directory: "/project/.claude/skills/review",
				entryName: "review",
				content: "---\nname: review\n---\nReview body.",
			},
		]);

		expect(
			matchedSkillNames("Use /review/file.ts /review.md /review,", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual(["review"]);
	});

	test("does not match path-like slashes", () => {
		const skills = discoverSkills([
			{
				directory: "/project/.claude/skills/review",
				entryName: "review",
				content: "---\nname: review\n---\nReview body.",
			},
		]);

		expect(
			matchedSkillNames(
				"Use src/review, a/review, or https://review.",
				skills,
				{ matchesLeadingCommand: false },
			),
		).toEqual([]);
	});

	test("matches a marker before ordinary punctuation", () => {
		const skills = discoverSkills([
			{
				directory: "/project/.claude/skills/review",
				entryName: "review",
				content: "---\nname: review\n---\nReview body.",
			},
		]);

		expect(
			matchedSkillNames("Please use /review.", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual(["review"]);
	});

	test("does not match @ mentions or unknown slash markers", () => {
		const skills = discoverSkills([
			{
				directory: "/project/.claude/skills/review",
				entryName: "review",
				content: "---\nname: review\n---\nReview body.",
			},
		]);

		expect(
			matchedSkillNames("Mention @review and /unknown.", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual([]);
	});
});

describe("matchedSkillNames in code", () => {
	const skills = discoverSkills([
		{
			directory: "/project/.claude/skills/review",
			entryName: "review",
			content: "---\nname: review\n---\nReview body.",
		},
	]);

	test("ignores markers inside inline code spans", () => {
		expect(
			matchedSkillNames("Run `use /review` now", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual([]);
	});

	test("matches markers outside inline code spans", () => {
		expect(
			matchedSkillNames("Run `ls` then /review", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual(["review"]);
	});

	test("closes a multi-backtick span only with a run of the same length", () => {
		expect(
			matchedSkillNames("a ``x ` /review y`` z", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual([]);
		expect(
			matchedSkillNames("a ``x ` y`` z /review", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual(["review"]);
	});

	test("treats an unmatched backtick run as literal text", () => {
		expect(
			matchedSkillNames("a ` b /review", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual(["review"]);
		expect(
			matchedSkillNames("a `` b ` /review", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual(["review"]);
	});

	test("ignores markers inside fenced code blocks", () => {
		const text = "see\n```sh\nuse /review\n```\nand /review";
		expect(
			matchedSkillNames(text, skills, { matchesLeadingCommand: false }),
		).toEqual(["review"]);
		expect(
			matchedSkillNames("see\n```sh\nuse /review\n```\n", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual([]);
	});

	test("supports tilde fences and requires a closing fence at least as long", () => {
		expect(
			matchedSkillNames("x\n~~~\n/review\n~~~\n", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual([]);
		expect(
			matchedSkillNames("x\n````\n```\n/review\n````\ny", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual([]);
		expect(
			matchedSkillNames("x\n````\n```\n/review\n````\ny /review", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual(["review"]);
	});

	test("runs an unclosed fence to the end of the text", () => {
		expect(
			matchedSkillNames("x\n```\nuse /review", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual([]);
	});

	test("does not let an inline span cross a fence", () => {
		expect(
			matchedSkillNames("a ` b\n```\nc\n```\n/review `", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual(["review"]);
	});

	test("keeps matching on lines before and after a fence", () => {
		expect(
			matchedSkillNames("x /review\n```\ny\n```\nz", skills, {
				matchesLeadingCommand: false,
			}),
		).toEqual(["review"]);
	});
});

describe("skillContextBlock", () => {
	test("labels the skill body with its name and absolute directory", () => {
		const skills = discoverSkills([
			{
				directory: "/Users/farreldarian/.claude/skills/use-oagent",
				entryName: "use-oagent",
				content: "---\nname: use-oagent\ndescription: test\n---\n\nUse oagent.",
			},
		]);
		const skill = skills.get("use-oagent");
		if (skill === undefined) {
			throw new Error("Expected use-oagent skill");
		}

		expect(skillContextBlock(skill)).toBe(
			`<skill name="use-oagent">
Base directory for this skill: /Users/farreldarian/.claude/skills/use-oagent

Use oagent.
</skill>`,
		);
	});
});

describe("isTypedForSkillTool", () => {
	test.each([
		"/review",
		"try /review here",
		"try /review",
		"try /review\nnext line",
	])("accepts %p", (text) => {
		expect(isTypedForSkillTool(text, "review")).toBe(true);
	});

	test.each([
		"try /review, then",
		"(/review)",
		"x/review",
		"/reviewer",
	])("rejects %p", (text) => {
		expect(isTypedForSkillTool(text, "review")).toBe(false);
	});

	test("treats regex metacharacters in the name literally", () => {
		expect(isTypedForSkillTool("run /a.b now", "a.b")).toBe(true);
		expect(isTypedForSkillTool("run /axb now", "a.b")).toBe(false);
	});
});

describe("skillMentionNote", () => {
	const skill = (name: string): DiscoveredSkill => ({
		name,
		directory: `/s/${name}`,
		body: "B",
		disableModelInvocation: false,
		allowInvocationByName: false,
		model: undefined,
		effort: undefined,
		fork: false,
		agent: undefined,
	});

	test("lists the mentioned skills", () => {
		expect(skillMentionNote([skill("review"), skill("use-opus-plan")])).toBe(
			`<skill-mention>
The user mentioned these skills, now available to the Skill tool:
- review
- use-opus-plan
</skill-mention>`,
		);
	});
});
