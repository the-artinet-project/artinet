import { beforeAll, describe, expect, it } from '@jest/globals';
import { GoogleGenAI } from '@google/genai';
import * as sdk from '@artinet/sdk';
import { dock } from '../../src/google/index.js';
import { INTEGRATION_TIMEOUT } from '../setup.js';

const geminiApiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
const testIfGeminiKey = geminiApiKey ? it : it.skip;

describe('Google GenAI Integration', () => {
    beforeAll(() => {
        if (!geminiApiKey) {
            console.log('Skipping Google GenAI integration tests: GEMINI_API_KEY or GOOGLE_API_KEY not set');
        }
    });

    testIfGeminiKey(
        'should dock and run a real Gemini model',
        async () => {
            const client = new GoogleGenAI({ apiKey: geminiApiKey });
            const artinetAgent = await dock(
                {
                    client,
                    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
                    config: { systemInstruction: 'Reply concisely with just the answer.' },
                },
                { name: 'Gemini Integration Agent' },
            );

            const result = (await artinetAgent.sendMessage(
                'What is 2 + 2? Reply with only the number.',
            )) as sdk.A2A.Task;

            expect(result.status.state).toBe('completed');
            expect(result.status.message?.parts[0].kind).toBe('text');
            if (result.status.message?.parts[0].kind === 'text') {
                expect(result.status.message.parts[0].text).toMatch(/4/);
            }
        },
        INTEGRATION_TIMEOUT,
    );
});
