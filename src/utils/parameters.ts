export function substituteParameters(prompt: string, parameters: Record<string, string>) {
    return prompt.replace(/\{\{(\w+)}}/g, (_: any, k: string) => parameters[k] ?? `{{${k}}}`);
}

export function resolveParameters(
    inputBlock: Record<string, string> | undefined,
    inputArgs: Record<string, string>,
): Record<string, string> {
    if (!inputBlock) return {};

    const inputs: Record<string, string> = {};
    for (const key of Object.keys(inputBlock)) {
        const value = inputArgs[key];
        if (!value) throw new Error(`Agent requires input "${key}" but it was not provided`);
        inputs[key] = value;
    }
    return inputs;
}
