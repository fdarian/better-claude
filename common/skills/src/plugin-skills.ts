import { childPath, documentsAt, type FileSystem } from "./skill-files";
import { type DiscoveredSkill, discoverSkills } from "./skill-mention";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(
	fileSystem: FileSystem,
	path: string,
): Promise<unknown> {
	if (!(await fileSystem.exists(path))) {
		return undefined;
	}

	return JSON.parse(await fileSystem.read(path));
}

function enabledPluginKeys(settings: JsonObject): string[] {
	const enabled = settings.enabledPlugins;
	if (!isObject(enabled)) {
		return [];
	}

	return Object.keys(enabled).filter((key) => enabled[key] === true);
}

async function installedRoot(
	fileSystem: FileSystem,
	installed: unknown,
	key: string,
): Promise<string | undefined> {
	if (!isObject(installed) || !isObject(installed.plugins)) {
		return undefined;
	}

	const installs = installed.plugins[key];
	if (!Array.isArray(installs)) {
		return undefined;
	}

	for (const install of installs) {
		if (
			isObject(install) &&
			typeof install.installPath === "string" &&
			(await fileSystem.exists(install.installPath))
		) {
			return install.installPath;
		}
	}

	return undefined;
}

function expandHome(path: string, home: string): string {
	if (path === "~") {
		return home;
	}

	return path.startsWith("~/") ? childPath(home, path.slice(2)) : path;
}

function directorySourcePath(entry: unknown, home: string): string | undefined {
	if (
		!isObject(entry) ||
		!isObject(entry.source) ||
		entry.source.source !== "directory" ||
		typeof entry.source.path !== "string"
	) {
		return undefined;
	}

	return expandHome(entry.source.path, home);
}

function marketplaceDirectoryFor(
	knownMarketplaces: unknown,
	settings: JsonObject,
	marketplaceName: string,
	home: string,
): string | undefined {
	const known = isObject(knownMarketplaces)
		? directorySourcePath(knownMarketplaces[marketplaceName], home)
		: undefined;
	if (known !== undefined) {
		return known;
	}

	return isObject(settings.extraKnownMarketplaces)
		? directorySourcePath(
				settings.extraKnownMarketplaces[marketplaceName],
				home,
			)
		: undefined;
}

// Claude Code loads relative-path plugins of a directory marketplace in place,
// so this must win over installPath, which can point at a stale cache copy.
async function marketplaceRoot(
	fileSystem: FileSystem,
	knownMarketplaces: unknown,
	settings: JsonObject,
	pluginName: string,
	marketplaceName: string,
	home: string,
): Promise<string | undefined> {
	const marketplaceDirectory = marketplaceDirectoryFor(
		knownMarketplaces,
		settings,
		marketplaceName,
		home,
	);
	if (marketplaceDirectory === undefined) {
		return undefined;
	}

	const manifest = await readJson(
		fileSystem,
		childPath(marketplaceDirectory, ".claude-plugin/marketplace.json"),
	);
	if (!isObject(manifest) || !Array.isArray(manifest.plugins)) {
		return undefined;
	}

	const entry = manifest.plugins.find(
		(candidate) => isObject(candidate) && candidate.name === pluginName,
	);
	if (!isObject(entry) || typeof entry.source !== "string") {
		return undefined;
	}

	const relative = entry.source.replace(/^\.\/?/, "").replace(/\/+$/, "");
	const root =
		relative === ""
			? marketplaceDirectory
			: childPath(marketplaceDirectory, relative);

	return (await fileSystem.exists(root)) ? root : undefined;
}

async function pluginSkillsFor(
	fileSystem: FileSystem,
	settings: JsonObject,
	installed: unknown,
	knownMarketplaces: unknown,
	key: string,
	home: string,
): Promise<DiscoveredSkill[]> {
	const separator = key.lastIndexOf("@");
	if (separator <= 0 || separator === key.length - 1) {
		return [];
	}

	const pluginName = key.slice(0, separator);
	const root =
		(await marketplaceRoot(
			fileSystem,
			knownMarketplaces,
			settings,
			pluginName,
			key.slice(separator + 1),
			home,
		)) ?? (await installedRoot(fileSystem, installed, key));
	if (root === undefined) {
		return [];
	}

	const documents = await documentsAt(fileSystem, childPath(root, "skills"));

	return Array.from(discoverSkills(documents).values()).map((skill) => ({
		...skill,
		name: `${pluginName}:${skill.name}`,
	}));
}

export async function discoverPluginSkills(
	fileSystem: FileSystem,
	home: string,
): Promise<ReadonlyMap<string, DiscoveredSkill>> {
	const settings = await readJson(
		fileSystem,
		childPath(home, ".claude/settings.json"),
	);
	if (!isObject(settings)) {
		return new Map();
	}

	const installed = await readJson(
		fileSystem,
		childPath(home, ".claude/plugins/installed_plugins.json"),
	);
	const knownMarketplaces = await readJson(
		fileSystem,
		childPath(home, ".claude/plugins/known_marketplaces.json"),
	);
	const skills = await Promise.all(
		enabledPluginKeys(settings).map((key) =>
			pluginSkillsFor(
				fileSystem,
				settings,
				installed,
				knownMarketplaces,
				key,
				home,
			),
		),
	);

	return new Map(skills.flat().map((skill) => [skill.name, skill]));
}
