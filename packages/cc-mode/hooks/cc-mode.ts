import type { InjectRule, SystemRule } from "./config";

type RuleScope = Pick<InjectRule, "entrypoint" | "cwd" | "model">;

export type SystemSource = { name: string; noLog: boolean } & (
	| { file: string }
	| { shell: string }
);

export type Invocation = {
	entrypoint: string | undefined;
	cwd: string;
	home: string;
	model: string;
};

/**
 * A Remote Control worker (`claude rc`, driven from the app) reports
 * `sdk-cli` like `claude -p` and SDK scripts do; only its environment kind
 * sets it apart, so it gets an entrypoint of its own.
 */
export function entrypointOf(
	entrypoint: string | undefined,
	environmentKind: string | undefined,
): string | undefined {
	return entrypoint === "sdk-cli" && environmentKind === "bridge"
		? "remote-control"
		: entrypoint;
}

function expandHome(path: string, home: string): string {
	const expanded =
		path === "~" || path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
	return expanded.length > 1 ? expanded.replace(/\/+$/, "") : expanded;
}

function modelMatches(patterns: readonly string[], model: string): boolean {
	const id = model.toLowerCase();
	return patterns.some((pattern) => id.includes(pattern.toLowerCase()));
}

function cwdMatches(pattern: string, invocation: Invocation): boolean {
	const directory = expandHome(pattern, invocation.home);
	return (
		invocation.cwd === directory ||
		invocation.cwd.startsWith(directory === "/" ? "/" : `${directory}/`)
	);
}

function scopeMatches(rule: RuleScope, invocation: Invocation): boolean {
	return (
		(rule.entrypoint === undefined ||
			(invocation.entrypoint !== undefined &&
				rule.entrypoint.includes(invocation.entrypoint))) &&
		(rule.cwd === undefined || cwdMatches(rule.cwd, invocation)) &&
		(rule.model === undefined || modelMatches(rule.model, invocation.model))
	);
}

export function skillsFor(
	rules: readonly InjectRule[],
	invocation: Invocation,
): readonly string[] {
	const names = rules
		.filter((rule) => scopeMatches(rule, invocation))
		.map((rule) => rule.skill);
	return Array.from(new Set(names));
}

function sourceIdentity(source: SystemSource): string {
	return "shell" in source ? `shell:${source.shell}` : `file:${source.file}`;
}

/**
 * The matching rules' sources, `~` expanded in file paths, one per name.
 * Rules sharing a name must resolve to the same source.
 */
export function systemSourcesFor(
	rules: readonly SystemRule[],
	invocation: Invocation,
): readonly SystemSource[] {
	const sources = new Map<string, SystemSource>();
	for (const rule of rules) {
		if (!scopeMatches(rule, invocation)) continue;
		const noLog = rule.noLog === true;
		const source: SystemSource =
			"shell" in rule
				? { name: rule.name, noLog, shell: rule.shell }
				: {
						name: rule.name,
						noLog,
						file: expandHome(rule.file, invocation.home),
					};
		const known = sources.get(rule.name);
		if (known === undefined) {
			sources.set(rule.name, source);
		} else if (sourceIdentity(known) !== sourceIdentity(source)) {
			throw new Error(`system rules share the name ${rule.name}`);
		} else {
			sources.set(rule.name, { ...known, noLog: known.noLog || noLog });
		}
	}
	return Array.from(sources.values());
}
