import { discoverPluginSkills } from "./plugin-skills";
import { childPath, documentsAt, type FileSystem } from "./skill-files";
import {
	type DiscoveredSkill,
	discoverSkills,
	type SkillDocument,
} from "./skill-mention";

const SKILLS_DIRECTORY = ".claude/skills";

async function skillDocuments(
	fileSystem: FileSystem,
	home: string,
	cwd: string,
): Promise<SkillDocument[]> {
	const directories = Array.from(
		new Set([
			childPath(home, SKILLS_DIRECTORY),
			childPath(cwd, SKILLS_DIRECTORY),
		]),
	);
	const documents = await Promise.all(
		directories.map((directory) => documentsAt(fileSystem, directory)),
	);

	return documents.flat();
}

/** Later sources win: plugin skills, then the user's, then the project's. */
export async function discoverAllSkills(
	fileSystem: FileSystem,
	home: string,
	cwd: string,
): Promise<ReadonlyMap<string, DiscoveredSkill>> {
	return new Map([
		...(await discoverPluginSkills(fileSystem, home)),
		...discoverSkills(await skillDocuments(fileSystem, home, cwd)),
	]);
}
