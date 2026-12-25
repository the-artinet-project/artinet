/**
 * @fileoverview google-genai -> artinet
 *
 * @module @artinet/cruiser/google
 * @description
 * This adapter "docks" Google GenAI ({@link GoogleAgent | `@google/genai`}) models
 * into artinet, enabling Gemini-powered agents to participate in A2A multi-agent
 * workflows alongside OpenAI, Claude, Mastra, LangChain, Pi, and Strands agents.
 *
 * ## Design Decisions
 *
 * 1. **Stateless Multi-Turn Replay**: Converts A2A task history plus the current
 *    user message into `@google/genai` `Content[]` on every invocation so
 *    conversation continuity is preserved without coupling to an in-memory session.
 *
 * 2. **Tool-to-Skill Reflection**: Any `functionDeclarations` configured on
 *    `agent.config.tools` are automatically surfaced as A2A `AgentSkill` entries
 *    on the generated AgentCard.
 *
 * 3. **Config Passthrough**: Accepts optional per-dock `GenerateContentConfig`
 *    overrides merged onto `agent.config`.
 *
 * 4. **Error-Explicit Failures**: Empty input, SDK invocation errors, and empty
 *    model responses yield explicit A2A `failed` status updates.
 *
 * ## Usage
 *
 * ```typescript
 * import { GoogleGenAI } from "@google/genai";
 * import { dock } from "@artinet/cruiser/google";
 * import { serve } from "@artinet/sdk";
 *
 * const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
 *
 * const artinetAgent = await dock(
 *   {
 *     client,
 *     model: "gemini-2.5-flash",
 *     config: { systemInstruction: "You are a helpful assistant." },
 *   },
 *   { name: "Gemini Assistant" }
 * );
 *
 * serve({ agent: artinetAgent, port: 3000 });
 * ```
 *
 * @see {@link https://googleapis.github.io/js-genai/} Google GenAI JS SDK Documentation
 */

import type { GenerateContentConfig } from '@google/genai';
import * as sdk from '@artinet/sdk';
import { Dock, Park } from '../corsair.js';
import {
    type GoogleAgent,
    convertToGoogleContent,
    extractA2AMessage,
    getAgentCard,
} from './utils.js';

/**
 * Per-dock configuration overrides merged into `agent.config` at execution time.
 */
export type GoogleDockOptions = GenerateContentConfig;

/**
 * @deprecated Use {@link GoogleDockOptions} instead.
 */
export type GoogleParkOptions = GoogleDockOptions;

/**
 * Docks a {@link GoogleAgent} (`@google/genai`) onto artinet.
 *
 * @param agent - The {@link GoogleAgent} client, model, and default config to dock
 * @param card - Optional {@link sdk.A2A.AgentCardParams} overrides
 * @param options - Optional {@link GoogleDockOptions} merged into `agent.config`
 * @returns A Promise resolving to an artinet-compatible {@link sdk.Agent}
 */
export const dock: Dock<GoogleAgent, GoogleDockOptions> = async (
    agent: GoogleAgent,
    card?: sdk.A2A.AgentCardParams,
    options?: GoogleDockOptions,
): Promise<sdk.Agent> => {
    const agentCard = await getAgentCard({ agent, card });
    sdk.logger.debug(`GoogleGenAI[${agentCard.name}]:[card:${JSON.stringify(agentCard)}]`);

    return sdk.cr8(agentCard).from(async function* (context: sdk.A2A.Context) {
        sdk.logger.debug(`GoogleGenAI[${agentCard.name}]:[context:${context.contextId}]: starting`);

        const task = await context.getTask();
        const history: sdk.A2A.Message[] = [...sdk.getLatestHistory(task), context.userMessage];
        const contents = history.map(convertToGoogleContent).filter((c) => (c.parts?.length ?? 0) > 0);

        if (contents.length === 0) {
            yield sdk.describe.update.failed({
                taskId: context.taskId,
                contextId: context.contextId,
                message: sdk.describe.message({
                    taskId: context.taskId,
                    contextId: context.contextId,
                    parts: [sdk.describe.part.text('no input content detected')],
                }),
            });
            return;
        }

        const mergedConfig: GenerateContentConfig | undefined =
            agent.config || options ? { ...(agent.config ?? {}), ...(options ?? {}) } : undefined;

        let response;
        try {
            response = await agent.client.models.generateContent({
                model: agent.model,
                contents,
                config: mergedConfig,
            });
        } catch (error) {
            sdk.logger.error('error invoking Google GenAI model', error);
            const errorMessage = error instanceof Error ? error.message : String(error);
            yield sdk.describe.update.failed({
                taskId: context.taskId,
                contextId: context.contextId,
                message: sdk.describe.message({
                    taskId: context.taskId,
                    contextId: context.contextId,
                    parts: [sdk.describe.part.text(`error invoking Google GenAI: ${errorMessage}`)],
                    metadata: {
                        ...(task.metadata ?? {}),
                        model: agent.model,
                        error: errorMessage,
                    },
                }),
            });
            return;
        }

        const responseMetadata: Record<string, unknown> = {
            model: agent.model,
            modelVersion: response.modelVersion,
            finishReason: response.candidates?.[0]?.finishReason,
            usageMetadata: response.usageMetadata,
        };

        const responseMessage = extractA2AMessage(
            context.taskId,
            context.contextId,
            response,
            responseMetadata,
        );

        if (!responseMessage) {
            yield sdk.describe.update.failed({
                taskId: context.taskId,
                contextId: context.contextId,
                message: sdk.describe.message({
                    taskId: context.taskId,
                    contextId: context.contextId,
                    parts: [sdk.describe.part.text('no response from Google GenAI')],
                    metadata: responseMetadata,
                }),
            });
            return;
        }

        yield sdk.describe.update.completed({
            taskId: context.taskId,
            contextId: context.contextId,
            message: responseMessage,
            metadata: {
                ...(task.metadata ?? {}),
                result: responseMetadata,
            },
        });
    });
};

export type { GoogleAgent } from './utils.js';

/**
 * @deprecated Use {@link dock} instead.
 */
export const park: Park<GoogleAgent, GoogleDockOptions> = dock;
