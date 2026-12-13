import { readFileSync } from 'node:fs';

export type BriefStatus = 'ready' | 'needs_input';

export interface Brief {
    status: BriefStatus;
    summary: string;
    values: Record<string, string>;
    questions?: string[];
}

export function loadBrief(filename: string): Brief {
    const brief = JSON.parse(readFileSync(filename, { encoding: 'utf8' })) as Brief;

    validateBrief(brief);

    return brief;
}

export function validateBrief(brief: Brief): void {
    if (brief == null || typeof brief !== 'object') {
        throw new Error('Brief must be an object');
    }

    if (brief.status !== 'ready' && brief.status !== 'needs_input') {
        throw new Error('Brief status must be "ready" or "needs_input"');
    }

    if (typeof brief.summary !== 'string') {
        throw new Error('Brief summary must be a string');
    }

    if (brief.values == null || typeof brief.values !== 'object' || Array.isArray(brief.values)) {
        throw new Error('Brief values must be an object');
    }

    for (const [key, value] of Object.entries(brief.values)) {
        if (typeof value !== 'string') {
            throw new Error(`Brief value "${key}" must be a string`);
        }
    }

    if (brief.questions !== undefined) {
        if (!Array.isArray(brief.questions) || brief.questions.some((question) => typeof question !== 'string')) {
            throw new Error('Brief questions must be an array of strings');
        }
    }
}

export function requireBriefValues(brief: Brief, required: string[]): void {
    const missing = required.filter((key) => brief.values[key] === undefined);

    if (missing.length > 0) {
        throw new Error(`Brief is missing values: ${missing.join(', ')}`);
    }
}
