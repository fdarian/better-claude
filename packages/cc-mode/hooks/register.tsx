import {
	type DiscoveredSkill,
	discoverAllSkills,
	type FileSystem,
	matchedSkillNames,
	skillContextBlock,
} from "@repo/skills";
import type { EngineInterface, On, PromptComposeSection } from "claude-code";

import type { CcModeInjection } from "../types";

import {
	entrypointOf,
	type Invocation,
	type SystemSource,
	skillsFor,
	systemSourcesFor,
} from "./cc-mode";
import { loadConfig } from "./config";
import { frontmatterValue, resolveEffort } from "./subagent-effort";

const compacted = { plugin: "cc-mode", key: "compacted" } as const;
const injections = { plugin: "cc-mode", key: "injections" } as const;
const pending = { plugin: "cc-mode", key: "pending" } as const;

/**
 * The hook API exposes no agent definition, so its file is found the way
 * Claude Code resolves it: project `.claude/agents` before the user's, by the
 * frontmatter `name`. Plugin and built-in agents have no file here and count
 * as not defining one.
 */
async function agentDefinesEffort(
	$: EngineInterface,
	agentId: string,
	home: string,
): Promise<boolean> {
	const agent = (await $.agent.list()).find((agent) => agent.id === agentId);
	if (agent === undefined) return false;
	const directories = [
		`${await $.session.cwd()}/.claude/agents`,
		`${home}/.claude/agents`,
	];
	for (const directory of directories) {
		if (!(await $.fs.exists(directory))) continue;
		for (const entry of await $.fs.list(directory)) {
			if (!entry.name.endsWith(".md")) continue;
			const content = await $.fs.read(`${directory}/${entry.name}`);
			if (frontmatterValue(content, "name") !== agent.type) continue;
			return frontmatterValue(content, "effort") !== undefined;
		}
	}
	return false;
}

async function systemText(
	$: EngineInterface,
	source: SystemSource,
): Promise<string> {
	if ("file" in source) return $.fs.read(source.file);
	const result = await $.process.run(["bash", "-c", source.shell]);
	if (result.exitCode !== 0) {
		throw new Error(
			`system shell failed (exit ${result.exitCode}): ${source.shell}\n${result.stderr}`,
		);
	}
	return result.stdout.trimEnd();
}

async function entrypoint($: EngineInterface): Promise<string | undefined> {
	return entrypointOf(
		await $.env.get("CLAUDE_CODE_ENTRYPOINT"),
		await $.env.get("CLAUDE_CODE_ENVIRONMENT_KIND"),
	);
}

async function currentInvocation(
	$: EngineInterface,
	home: string,
): Promise<Invocation> {
	return {
		entrypoint: await entrypoint($),
		// Not cwd(): a shell `cd` moves that, and the skills would be lost at the next compaction.
		cwd: await $.session.root(),
		home,
		model: await $.session.model(),
	};
}

/** The skills the `inject` rules match, in rule order. */
async function matchedSkills(
	$: EngineInterface,
	loaded: Awaited<ReturnType<typeof loadConfig>>,
	invocation: Invocation,
): Promise<Map<string, DiscoveredSkill>> {
	const names = skillsFor(loaded.config.inject, invocation);
	if (names.length === 0) return new Map();
	const fileSystem: FileSystem = {
		exists: (path) => $.fs.exists(path),
		list: (path) => $.fs.list(path),
		read: (path) => $.fs.read(path),
	};
	const discovered = await discoverAllSkills(
		fileSystem,
		invocation.home,
		invocation.cwd,
	);
	return new Map(
		names.map((name) => {
			const skill = discovered.get(name);
			if (skill === undefined) throw new Error(`Unknown skill: ${name}`);
			return [name, skill];
		}),
	);
}

/**
 * Auto-compaction runs inside a turn, so waiting for the next prompt would
 * leave the rest of the turn without the skills. An appended row is hidden from
 * the user; a message added to the compaction's result would show as a prompt.
 */
async function restoreSkills($: EngineInterface): Promise<void> {
	const loaded = await loadConfig($);
	const skills = await matchedSkills(
		$,
		loaded,
		await currentInvocation($, loaded.home),
	);
	if (skills.size > 0) {
		await $.session.append({
			message: {
				type: "user",
				content: Array.from(skills.values(), (skill) => ({
					type: "text",
					text: skillContextBlock(skill),
				})),
			},
		});
	}
	await $.state.set(compacted, "restored");
}

export function register(on: On): void {
	const definesEffort = new Map<string, Promise<boolean>>();

	on("prompt.submit", async ($, e, next) => {
		await $.state.set(pending, null);
		const compaction = (await $.state.get(compacted)).value;
		const afterCompaction =
			compaction === "pending" || compaction === "restored";
		if ((await $.session.turns()) !== 0 && !afterCompaction) return next(e);

		const loaded = await loadConfig($);
		const invocation = await currentInvocation($, loaded.home);
		const skills = await matchedSkills($, loaded, invocation);
		const system = systemSourcesFor(loaded.config.system, invocation)
			.filter((source) => !source.noLog)
			.map((source) => source.name);
		// A mid-prompt mention is loaded by the model through the Skill tool, after skill-mention's note.
		const mentioned = matchedSkillNames(e.text, skills, {
			matchesLeadingCommand: false,
		});
		const injected = Array.from(skills).filter(
			(entry) => !mentioned.includes(entry[0]),
		);
		const names = injected.map((entry) => entry[0]);
		const blocks =
			compaction === "restored"
				? []
				: injected.map((entry) => skillContextBlock(entry[1]));
		if (afterCompaction) await $.state.set(compacted, null);
		if (names.length > 0 || system.length > 0) {
			await $.state.set(pending, { skills: [...names], system });
		}
		return next({
			...e,
			context: [...(e.context ?? []), ...blocks],
		});
	});

	on("prompt.compose", async ($, e, next) => {
		const result = await next(e);
		// Compose fires only for the main loop (observed on 2.1.306; the d.ts is
		// silent): subagents carry their own prompt. A teammate renders its
		// lead's prompt, so it is the one other caller to skip.
		if (e.traits.includes("teammate")) return result;
		const loaded = await loadConfig($);
		const home = loaded.home;
		const sources = systemSourcesFor(loaded.config.system, {
			entrypoint: await entrypoint($),
			cwd: await $.session.cwd(),
			home,
			model: e.model,
		});
		const sections: PromptComposeSection[] = [];
		for (const source of sources) {
			sections.push({
				id: `cc-mode:${source.name}`,
				text: await systemText($, source),
				scope: "session",
			});
		}
		return { sections: [...result.sections, ...sections] };
	});

	on("session.append", async ($, e, next) => {
		if (
			e.agentId !== undefined ||
			e.door !== "prompt" ||
			e.message.type !== "user"
		)
			return next(e);
		const notice = (await $.state.get(pending)).value;
		const result = await next(e);
		if (notice === undefined || notice === null) return result;
		const recorded = await $.state.get(injections);
		const injection: CcModeInjection = {
			uuid: e.uuid,
			skills: notice.skills,
			system: notice.system,
		};
		await $.state.set(injections, [...(recorded.value ?? []), injection]);
		await $.state.set(pending, null);
		return result;
	});

	on("turn.step", async function* ($, e, next) {
		if (e.agentId === undefined) {
			if ((await $.state.get(compacted)).value === "pending") {
				await restoreSkills($);
			}
			return yield* next(e);
		}
		const loaded = await loadConfig($);
		const home = loaded.home;
		const effort = resolveEffort(e.model, loaded.config.subagent.effort);
		if (effort === undefined) return yield* next(e);
		const agentId = e.agentId;
		let defined = definesEffort.get(agentId);
		if (defined === undefined) {
			defined = agentDefinesEffort($, agentId, home);
			definesEffort.set(agentId, defined);
		}
		return yield* next((await defined) ? e : { ...e, effort });
	});

	on("session.compact", async ($, e, next) => {
		const result = await next(e);
		if (
			e.agentId === undefined &&
			e.trigger !== "precompute" &&
			result.skip === undefined
		) {
			await $.state.set(compacted, "pending");
		}
		return result;
	});

	on("ui.render", { component: "UserMessage" }, async ($, e, next) => {
		const recorded = await $.state.get(injections);
		const entry = recorded.value?.find((entry) => entry.uuid === e.requestId);
		if (entry === undefined) return next(e);
		const elements = $.ui.resolve(e);
		const Box = elements.Box;
		const Text = elements.Text;
		return (
			<Box flexDirection="column">
				{await next(e)}
				{entry.skills.length > 0 && (
					<Text dimColor>Auto-applied skills: {entry.skills.join(", ")}</Text>
				)}
				{entry.system !== undefined && entry.system.length > 0 && (
					<Text dimColor>
						Auto-applied system prompts: {entry.system.join(", ")}
					</Text>
				)}
			</Box>
		);
	});
}
