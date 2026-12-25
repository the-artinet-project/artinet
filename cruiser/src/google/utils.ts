/**
 * @fileoverview google-genai -> artinet utils
 *
 * @module @artinet/cruiser/google/utils
 * @internal
 * @description
 * Internal utilities for the Google GenAI (`@google/genai`) adapter. Handles
 * conversion between `@google/genai` types and A2A protocol types.
 */

import * as sdk from '@artinet/sdk';
import type {
    Content,
    FunctionDeclaration,
    GenerateContentConfig,
    GenerateContentResponse,
    GoogleGenAI,
    Part,
    Tool,
} from '@google/genai';

/**
 * Configuration describing a Google GenAI agent docked onto artinet.
 */
export interface GoogleAgent {
    /** A `@google/genai` `GoogleGenAI` client instance (or compatible stub). */
    client: Pick<GoogleGenAI, 'models'>;
    /** Gemini model ID (for example `"gemini-2.5-flash"`). */
    model: string;
    /** Optional default `GenerateContentConfig` (systemInstruction, tools, temperature, etc.). */
    config?: GenerateContentConfig;
    /** Optional agent display name used when no `card.name` override is given. */
    name?: string;
    /** Optional agent description used when no `card.description` override is given. */
    description?: string;
}

/**
 * Extracts `FunctionDeclaration` entries from `@google/genai` tool configs
 * and maps them to A2A {@link sdk.A2A.AgentSkill} definitions.
 *
 * @internal
 */
export function convertToolsToSkills(tools?: GenerateContentConfig['tools']): sdk.A2A.AgentSkill[] {
    if (!Array.isArray(tools)) {
        return [];
    }

    const skills: sdk.A2A.AgentSkill[] = [];
    for (const tool of tools) {
        if (!tool || typeof tool !== 'object') {
            continue;
        }
        const decls = (tool as Tool).functionDeclarations;
        if (!Array.isArray(decls)) {
            continue;
        }
        for (const fn of decls as FunctionDeclaration[]) {
            if (!fn?.name) {
                continue;
            }
            skills.push({
                id: fn.name,
                name: fn.name,
                description: fn.description || `Function tool ${fn.name}`,
                tags: ['tool', 'google-genai'],
            });
        }
    }
    return skills;
}

/**
 * Builds an {@link sdk.A2A.AgentCard} from a {@link GoogleAgent} definition.
 */
export async function getAgentCard({
    agent,
    card,
}: {
    agent: GoogleAgent;
    card?: sdk.A2A.AgentCardParams;
}): Promise<sdk.A2A.AgentCard> {
    const defaultDescription =
        agent.description ||
        (typeof agent.config?.systemInstruction === 'string'
            ? agent.config.systemInstruction
            : `Google GenAI agent powered by ${agent.model}`);

    const cardOverrides = typeof card === 'string' ? { name: card } : card;

    return sdk.describe.card({
        name: agent.name || `google-${agent.model}`,
        description: defaultDescription,
        capabilities: {
            streaming: false,
            pushNotifications: true,
            stateTransitionHistory: false,
        },
        defaultInputModes: ['text'],
        defaultOutputModes: ['text'],
        skills: convertToolsToSkills(agent.config?.tools),
        ...cardOverrides,
    });
}

/**
 * Converts an {@link sdk.A2A.Message} to a `@google/genai` {@link Content} item.
 */
export function convertToGoogleContent(message: sdk.A2A.Message): Content {
    const role = message.role === 'user' ? 'user' : 'model';
    const parts: Part[] = [];

    for (const part of message.parts ?? []) {
        if (part.kind === 'text') {
            parts.push({ text: part.text });
        } else if (part.kind === 'file') {
            if ('bytes' in part.file && part.file.bytes) {
                parts.push({
                    inlineData: {
                        mimeType: part.file.mimeType || 'application/octet-stream',
                        data: part.file.bytes,
                    },
                });
            } else if ('uri' in part.file && part.file.uri) {
                parts.push({
                    fileData: {
                        mimeType: part.file.mimeType || 'application/octet-stream',
                        fileUri: part.file.uri,
                    },
                });
            }
        } else if (part.kind === 'data') {
            parts.push({ text: JSON.stringify(part.data) });
        }
    }

    return { role, parts };
}

/**
 * Extracts text and structured parts from a {@link GenerateContentResponse}
 * into an {@link sdk.A2A.Message}. Returns `undefined` when no output is present.
 */
export function extractA2AMessage(
    taskId: string,
    contextId: string,
    response: GenerateContentResponse,
    metadata?: Record<string, unknown>,
): sdk.A2A.Message | undefined {
    const parts: sdk.A2A.Part[] = [];

    const candidateParts = response.candidates?.[0]?.content?.parts;
    if (Array.isArray(candidateParts) && candidateParts.length > 0) {
        for (const p of candidateParts) {
            if (typeof p.text === 'string' && p.text.length > 0) {
                parts.push(sdk.describe.part.text(p.text));
            } else if (p.functionCall) {
                parts.push(
                    sdk.describe.part.data({
                        functionCall: {
                            name: p.functionCall.name,
                            args: p.functionCall.args ?? {},
                        },
                    }),
                );
            }
        }
    }

    if (parts.length === 0 && typeof response.text === 'string' && response.text.length > 0) {
        parts.push(sdk.describe.part.text(response.text));
    }

    if (parts.length === 0) {
        return undefined;
    }

    return sdk.describe.message({
        taskId,
        contextId,
        parts,
        metadata,
    });
}
