export function substituteArguments(
	body: string,
	args: string | undefined,
): string {
	const given = args === undefined || args.trim() === "" ? undefined : args;

	if (body.includes("$ARGUMENTS")) {
		return body.replaceAll("$ARGUMENTS", given === undefined ? "" : given);
	}

	return given === undefined ? body : `${body}\n\nARGUMENTS: ${given}`;
}
