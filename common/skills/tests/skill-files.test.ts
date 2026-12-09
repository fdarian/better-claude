import { describe, expect, test } from "bun:test";

import { documentsAt, type FileSystem } from "../src/skill-files";

function listedFileSystem(
	entries: { name: string; kind: string }[],
	files: Record<string, string>,
): FileSystem {
	return {
		exists: async (path) => path === "/skills" || path in files,
		read: async (path) => {
			const content = files[path];
			if (content === undefined) {
				throw new Error(`ENOENT: ${path}`);
			}
			return content;
		},
		list: async () => entries,
	};
}

describe("documentsAt", () => {
	test("reads a symlinked skill directory", async () => {
		const fileSystem = listedFileSystem(
			[
				{ name: "linked", kind: "other" },
				{ name: "real", kind: "dir" },
			],
			{
				"/skills/linked/SKILL.md": "Linked body.",
				"/skills/real/SKILL.md": "Real body.",
			},
		);

		const documents = await documentsAt(fileSystem, "/skills");

		expect(documents.map((document) => document.entryName).sort()).toEqual([
			"linked",
			"real",
		]);
	});

	test("skips files and links without a SKILL.md", async () => {
		const fileSystem = listedFileSystem(
			[
				{ name: "README.md", kind: "file" },
				{ name: "dangling", kind: "other" },
			],
			{ "/skills/README.md": "Not a skill." },
		);

		expect(await documentsAt(fileSystem, "/skills")).toEqual([]);
	});
});
