import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSlot } from '../src/provider/models.js';

const global = {
    LLM_BASE_URL: 'https://litellm/v1',
    LLM_API_KEY: 'global-key',
};

test('resolves per-slot model, key and base url', () => {
    const env = {
        ...global,
        LLM_MODEL_FAST: 'openai/gpt-4o-mini',
        LLM_API_KEY_FAST: 'fast-key',
        LLM_BASE_URL_FAST: 'https://fast/v1',
    };

    assert.deepEqual(resolveSlot(env, 'fast'), {
        model: 'openai/gpt-4o-mini',
        apiKey: 'fast-key',
        baseUrl: 'https://fast/v1',
    });
});

test('per-slot key and url override global', () => {
    const env = {
        ...global,
        LLM_MODEL_SMART: 'anthropic/claude-sonnet-5-5',
        LLM_API_KEY_SMART: 'smart-key',
        LLM_BASE_URL_SMART: 'https://smart/v1',
    };

    assert.deepEqual(resolveSlot(env, 'smart'), {
        model: 'anthropic/claude-sonnet-5-5',
        apiKey: 'smart-key',
        baseUrl: 'https://smart/v1',
    });
});

test('falls back to global key and url when slot has none', () => {
    const env = {
        ...global,
        LLM_MODEL_FAST: 'openai/gpt-4o-mini',
    };

    assert.deepEqual(resolveSlot(env, 'fast'), {
        model: 'openai/gpt-4o-mini',
        apiKey: 'global-key',
        baseUrl: 'https://litellm/v1',
    });
});

test('throws when model is missing (no default model)', () => {
    assert.throws(() => resolveSlot(global, 'fast'), /Missing env var: LLM_MODEL_FAST/);
});

test('throws when api key is missing on both levels', () => {
    const env = {
        LLM_BASE_URL: 'https://litellm/v1',
        LLM_MODEL_FAST: 'openai/gpt-4o-mini',
    };

    assert.throws(() => resolveSlot(env, 'fast'), /Missing env var: LLM_API_KEY_FAST/);
});

test('throws when base url is missing on both levels', () => {
    const env = {
        LLM_API_KEY: 'global-key',
        LLM_MODEL_FAST: 'openai/gpt-4o-mini',
    };

    assert.throws(() => resolveSlot(env, 'fast'), /Missing env var: LLM_BASE_URL_FAST/);
});

test('normalizes slot name to upper case with underscores', () => {
    const env = {
        ...global,
        LLM_MODEL_MY_MODEL: 'openai/gpt-4o-mini',
    };

    assert.equal(resolveSlot(env, 'my-model').model, 'openai/gpt-4o-mini');
});

test('uppercases lowercase slot names', () => {
    const env = {
        ...global,
        LLM_MODEL_FAST: 'openai/gpt-4o-mini',
    };

    assert.equal(resolveSlot(env, 'fast').model, 'openai/gpt-4o-mini');
});
