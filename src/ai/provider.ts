import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModelV2 } from '@ai-sdk/provider';

export interface ModelFactoryInput {
  baseUrl: string;
  apiKey: string;
  modelId: string;
}

/**
 * Build a LanguageModel backed by any OpenAI-compatible endpoint. This
 * intentionally uses the compatible provider (not per-vendor SDKs) so that
 * users can point at OpenAI, DeepSeek, Moonshot, OpenRouter, local vLLM, or
 * the Vercel AI Gateway without changing code.
 */
export function buildModel(input: ModelFactoryInput): LanguageModelV2 {
  const provider = createOpenAICompatible({
    name: 'byo',
    baseURL: input.baseUrl.replace(/\/+$/, ''),
    apiKey: input.apiKey,
  });
  return provider(input.modelId);
}
