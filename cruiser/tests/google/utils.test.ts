import { describe, expect, it, jest } from '@jest/globals';
import type { GenerateContentResponse } from '@google/genai';
import * as sdk from '@artinet/sdk';
import { dock } from '../../src/google/index.js';
import {
    type GoogleAgent,
    convertToGoogleContent,
    convertToolsToSkills,
    extractA2AMessage,
    getAgentCard,
} from '../../src/google/utils.js';

function createStubAgent(
    impl: (params: unknown) => Promise<Partial<GenerateContentResponse>>,
    overrides: Partial<GoogleAgent> = {},
): GoogleAgent {
    return {
        client: {
            models: {
                generateContent: jest.fn(impl) as unknown as GoogleAgent['client']['models']['generateContent'],
            } as unknown as GoogleAgent['client']['models'],
        },
        model: 'gemini-2.5-flash',
        name: 'Gemini Test Agent',
        config: {
            systemInstruction: 'Respond concisely.',
        },
        ...overrides,
    };
}

describe('Google GenAI Utils', () => {
    it('maps function declarations into A2A agent skills', () => {
        const skills = convertToolsToSkills([
            {
                functionDeclarations: [
                    { name: 'lookup_weather', description: 'Fetch current weather by city' },
                    { name: 'ping' },
                ],
            },
        ]);

        expect(skills).toHaveLength(2);
        expect(skills[0]).toEqual({
            id: 'lookup_weather',
            name: 'lookup_weather',
            description: 'Fetch current weather by city',
            tags: ['tool', 'google-genai'],
        });
        expect(skills[1].description).toBe('Function tool ping');
    });

    it('builds an AgentCard from GoogleAgent metadata and overrides', async () => {
        const agent = createStubAgent(async () => ({ text: 'ok' }), {
            config: {
                systemInstruction: 'Default instructions',
                tools: [{ functionDeclarations: [{ name: 'search', description: 'Search docs' }] }],
            },
        });

        const card = await getAgentCard({ agent, card: { name: 'Custom Gemini' } });
        expect(card.name).toBe('Custom Gemini');
        expect(card.description).toBe('Default instructions');
        expect(card.skills).toHaveLength(1);
        expect(card.skills[0].id).toBe('search');
    });

    it('converts A2A text, data, and file messages into Google Content', () => {
        const userMsg = sdk.describe.message({
            role: 'user',
            parts: [
                sdk.describe.part.text('Analyze this'),
                sdk.describe.part.data({ key: 'value' }),
                { kind: 'file', file: { bytes: 'aGVsbG8=', mimeType: 'text/plain' } },
            ],
        });
        const userContent = convertToGoogleContent(userMsg);
        expect(userContent.role).toBe('user');
        expect(userContent.parts).toEqual([
            { text: 'Analyze this' },
            { text: '{"key":"value"}' },
            { inlineData: { mimeType: 'text/plain', data: 'aGVsbG8=' } },
        ]);

        const agentMsg = sdk.describe.message({
            role: 'agent',
            parts: [sdk.describe.part.text('Done')],
        });
        expect(convertToGoogleContent(agentMsg)).toEqual({
            role: 'model',
            parts: [{ text: 'Done' }],
        });
    });

    it('extracts text and functionCall parts from GenerateContentResponse', () => {
        const resp = {
            candidates: [
                {
                    content: {
                        parts: [
                            { text: 'Checking weather...' },
                            { functionCall: { name: 'lookup_weather', args: { city: 'Zurich' } } },
                        ],
                    },
                },
            ],
        } as unknown as GenerateContentResponse;

        const msg = extractA2AMessage('t1', 'c1', resp);
        expect(msg).toBeDefined();
        expect(msg?.parts).toHaveLength(2);
        expect(msg?.parts[0]).toEqual({ kind: 'text', text: 'Checking weather...' });
        expect(msg?.parts[1]).toEqual({
            kind: 'data',
            data: { functionCall: { name: 'lookup_weather', args: { city: 'Zurich' } } },
        });
    });
});

describe('Google GenAI Dock', () => {
    it('docks a GoogleAgent, sends history, and completes with text output', async () => {
        const stub = createStubAgent(async () => ({
            text: '4',
            modelVersion: 'gemini-2.5-flash',
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '4' }] } }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, totalTokenCount: 11 },
        }) as unknown as Partial<GenerateContentResponse>);

        const artinetAgent = await dock(stub, { name: 'Gemini Math' }, { temperature: 0 });
        const result = (await artinetAgent.sendMessage('What is 2 + 2?')) as sdk.A2A.Task;

        expect(result.status.state).toBe('completed');
        expect(result.status.message?.parts[0]).toEqual({ kind: 'text', text: '4' });
        expect(stub.client.models.generateContent).toHaveBeenCalledWith(
            expect.objectContaining({
                model: 'gemini-2.5-flash',
                config: expect.objectContaining({
                    systemInstruction: 'Respond concisely.',
                    temperature: 0,
                }),
            }),
        );
    });

    it('returns a failed task update when no input content is detected', async () => {
        const stub = createStubAgent(async () => ({ text: 'unused' }));
        const artinetAgent = await dock(stub);

        const result = (await artinetAgent.sendMessage(
            sdk.describe.message({ role: 'user', parts: [] }),
        )) as sdk.A2A.Task;

        expect(result.status.state).toBe('failed');
        expect(result.status.message?.parts[0]).toEqual({
            kind: 'text',
            text: 'no input content detected',
        });
    });

    it('returns a failed task update when the model throws an error', async () => {
        const stub = createStubAgent(async () => {
            throw new Error('quota exceeded');
        });
        const artinetAgent = await dock(stub);

        const result = (await artinetAgent.sendMessage('Hello')) as sdk.A2A.Task;

        expect(result.status.state).toBe('failed');
        expect(result.status.message?.parts[0]).toEqual({
            kind: 'text',
            text: 'error invoking Google GenAI: quota exceeded',
        });
    });

    it('returns a failed task update when the model returns empty content', async () => {
        const stub = createStubAgent(async () => ({ candidates: [] }));
        const artinetAgent = await dock(stub);

        const result = (await artinetAgent.sendMessage('Hello')) as sdk.A2A.Task;

        expect(result.status.state).toBe('failed');
        expect(result.status.message?.parts[0]).toEqual({
            kind: 'text',
            text: 'no response from Google GenAI',
        });
    });
});
