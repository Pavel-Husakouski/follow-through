export interface SlotConfig {
    model: string;
    apiKey: string;
    baseUrl: string;
}

function normalizeSlot(slot: string): string {
    return slot.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

export function resolveSlot(env: Record<string, string | undefined>, slot: string): SlotConfig {
    const suffix = normalizeSlot(slot);

    const model = env[`LLM_MODEL_${suffix}`];
    const apiKey = env[`LLM_API_KEY_${suffix}`] ?? env['LLM_API_KEY'];
    const baseUrl = env[`LLM_BASE_URL_${suffix}`] ?? env['LLM_BASE_URL'];

    if (!model) {
        throw new Error(`Missing env var: LLM_MODEL_${suffix}`);
    }

    if (!apiKey) {
        throw new Error(`Missing env var: LLM_API_KEY_${suffix} (or LLM_API_KEY)`);
    }

    if (!baseUrl) {
        throw new Error(`Missing env var: LLM_BASE_URL_${suffix} (or LLM_BASE_URL)`);
    }

    return { model, apiKey, baseUrl };
}
