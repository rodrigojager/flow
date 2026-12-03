/** Writes one line to standard output. The one copy for the CLI. */
export function print(line: string): void {
    process.stdout.write(`${line}\n`);
}

/** Writes a value as indented JSON (`--json`). */
export function printJson(value: unknown): void {
    print(JSON.stringify(value, null, 2));
}
