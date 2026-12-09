import { describe, expect, test } from "bun:test";

import { substituteArguments } from "../src/skill-arguments";

describe("substituteArguments", () => {
	test("replaces every placeholder", () => {
		expect(substituteArguments("a $ARGUMENTS b $ARGUMENTS", "x y")).toBe(
			"a x y b x y",
		);
	});

	test("appends the arguments when there is no placeholder", () => {
		expect(substituteArguments("Body.", "x y")).toBe("Body.\n\nARGUMENTS: x y");
	});

	test("leaves the body alone without arguments", () => {
		expect(substituteArguments("Body.", "")).toBe("Body.");
		expect(substituteArguments("Body.", undefined)).toBe("Body.");
	});

	test("removes the placeholder when no arguments were given", () => {
		expect(substituteArguments("a $ARGUMENTS b", undefined)).toBe("a  b");
	});
});
