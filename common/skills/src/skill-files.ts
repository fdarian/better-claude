import type { SkillDocument } from "./skill-mention";

/** The slice of a hook's `$.fs` that skill discovery reads through. */
export type FileSystem = {
	exists: (path: string) => Promise<boolean>;
	list: (path: string) => Promise<readonly { name: string; kind: string }[]>;
	read: (path: string) => Promise<string>;
};

export function childPath(directory: string, child: string): string {
	return directory.endsWith("/")
		? `${directory}${child}`
		: `${directory}/${child}`;
}

async function documentAt(
	fileSystem: FileSystem,
	directory: string,
	entryName: string,
): Promise<SkillDocument | undefined> {
	const path = childPath(childPath(directory, entryName), "SKILL.md");
	if (!(await fileSystem.exists(path))) {
		return undefined;
	}

	return {
		directory: childPath(directory, entryName),
		entryName,
		content: await fileSystem.read(path),
	};
}

export async function documentsAt(
	fileSystem: FileSystem,
	directory: string,
): Promise<SkillDocument[]> {
	if (!(await fileSystem.exists(directory))) {
		return [];
	}

	const entries = await fileSystem.list(directory);
	const documents = await Promise.all(
		entries
			// A symlinked skill lists as "other", not "dir"; documentAt skips
			// anything without a SKILL.md behind it.
			.filter((entry) => entry.kind !== "file")
			.map((entry) => documentAt(fileSystem, directory, entry.name)),
	);

	return documents.filter(
		(document): document is SkillDocument => document !== undefined,
	);
}
