import type { EngineInterface } from "claude-code";
import { Effect, Schema } from "effect";
import { parse } from "soml-lang";

export const FAMILIES = ["sonnet", "opus", "haiku"] as const;
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export type Family = (typeof FAMILIES)[number];
export type Effort = (typeof EFFORTS)[number];

const NonEmptyStrings = Schema.Array(Schema.NonEmptyString);

const scopeFields = {
	/** CLAUDE_CODE_ENTRYPOINT values, plus `remote-control` (see `entrypointOf`); absent matches every entrypoint. */
	entrypoint: Schema.optionalKey(Schema.Array(Schema.String)),
	/** Matches this directory and anything under it; `~` is HOME. */
	cwd: Schema.optionalKey(Schema.NonEmptyString),
	/** Case-insensitive substrings of the session model id; absent matches every model. */
	model: Schema.optionalKey(NonEmptyStrings),
};

export const InjectRule = Schema.Struct({
	skill: Schema.NonEmptyString,
	...scopeFields,
});
export type InjectRule = typeof InjectRule.Type;

const systemFields = {
	name: Schema.NonEmptyString,
	noLog: Schema.optionalKey(Schema.Boolean),
	...scopeFields,
};

/**
 * Appends text to the main agent's system prompt: the content of `file`
 * (absolute, `~` is HOME), or the stdout of `shell` run with `bash -c`, read
 * on each compose. `name` identifies the section (`cc-mode:<name>`) and is
 * shown in the UI notice; rules sharing a name must resolve to the same source.
 * `noLog` keeps the section out of the notice while still injecting it.
 */
export const SystemRule = Schema.Union([
	Schema.Struct({ ...systemFields, shell: Schema.NonEmptyString }),
	Schema.Struct({
		...systemFields,
		file: Schema.String.pipe(Schema.check(Schema.isPattern(/^(\/|~\/)/))),
	}),
]);
export type SystemRule = typeof SystemRule.Type;

const EffortOverride = Schema.Struct({
	enabled: Schema.Boolean,
	effort: Schema.Literals(EFFORTS),
});

export const SubagentEffort = Schema.Struct({
	sonnet: Schema.optionalKey(EffortOverride),
	opus: Schema.optionalKey(EffortOverride),
	haiku: Schema.optionalKey(EffortOverride),
});
export type SubagentEffortConfig = typeof SubagentEffort.Type;

export const Config = Schema.Struct({
	inject: Schema.Array(InjectRule).pipe(
		Schema.withDecodingDefaultKey(Effect.succeed([])),
	),
	system: Schema.Array(SystemRule).pipe(
		Schema.withDecodingDefaultKey(Effect.succeed([])),
	),
	subagent: Schema.Struct({
		effort: SubagentEffort.pipe(
			Schema.withDecodingDefaultKey(Effect.succeed({})),
		),
	}).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});
export type Config = typeof Config.Type;

const decodeConfig = Schema.decodeUnknownSync(Config, {
	onExcessProperty: "error",
});

function parseText(path: string, text: string): unknown {
	return path.endsWith(".soml")
		? parse(text, { integers: "number" })
		: JSON.parse(text);
}

async function readConfigText(
	$: EngineInterface,
	home: string,
): Promise<{ path: string; text: string } | undefined> {
	const directory = `${home}/.config/cc-mode`;
	const found: string[] = [];
	for (const name of ["config.soml", "config.json"]) {
		if (await $.fs.exists(`${directory}/${name}`)) {
			found.push(`${directory}/${name}`);
		}
	}
	if (found.length > 1) {
		throw new Error(
			`cc-mode config exists in two formats, keep one: ${found.join(" and ")}`,
		);
	}
	const path = found[0];
	return path === undefined ? undefined : { path, text: await $.fs.read(path) };
}

export function decodeConfigFile(path: string, text: string): Config {
	try {
		return decodeConfig(parseText(path, text));
	} catch (cause) {
		const reason = cause instanceof Error ? cause.message : String(cause);
		throw new Error(`${path}: ${reason}`, { cause });
	}
}

/** An absent config file is an empty config. */
export async function loadConfig(
	$: EngineInterface,
): Promise<{ home: string; config: Config }> {
	const home = await $.env.get("HOME");
	if (home === undefined || home === "")
		throw new Error("cc-mode requires HOME");
	const file = await readConfigText($, home);
	return {
		home,
		config:
			file === undefined
				? decodeConfig({})
				: decodeConfigFile(file.path, file.text),
	};
}
