import type { LanguageModelV3 } from '@ai-sdk/provider';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createMistral } from '@ai-sdk/mistral';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createXai } from '@ai-sdk/xai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { ProviderName } from '../config.ts';

export interface ModelFactoryInput {
  provider: ProviderName;
  apiKey: string;
  modelId: string;
  /** Only used when `provider === 'openai-compatible'`. */
  baseUrl?: string | undefined;
}

/**
 * Build a LanguageModel using the first-party AI SDK provider for the selected
 * name. Each provider's own package handles capability negotiation (structured
 * outputs, tool calling, pricing headers, auth headers) correctly — no
 * capability flags required here.
 *
 * `openai-compatible` is the explicit escape hatch for self-hosted vLLM /
 * custom endpoints; it needs a base URL and we enable `supportsStructuredOutputs`
 * so `Output.object({ schema })` + tool input schemas are honored on the wire.
 */
export function buildModel(input: ModelFactoryInput): LanguageModelV3 {
  switch (input.provider) {
    case 'openai':
      return createOpenAI({ apiKey: input.apiKey })(input.modelId);
    case 'anthropic':
      return createAnthropic({ apiKey: input.apiKey })(input.modelId);
    case 'deepseek':
      return createDeepSeek({ apiKey: input.apiKey })(input.modelId);
    case 'google':
      return createGoogleGenerativeAI({ apiKey: input.apiKey })(input.modelId);
    case 'groq':
      return createGroq({ apiKey: input.apiKey })(input.modelId);
    case 'mistral':
      return createMistral({ apiKey: input.apiKey })(input.modelId);
    case 'xai':
      return createXai({ apiKey: input.apiKey })(input.modelId);
    case 'openrouter':
      return createOpenRouter({ apiKey: input.apiKey }).chat(input.modelId);
    case 'openai-compatible': {
      if (!input.baseUrl) {
        throw new Error("llm-base-url is required when llm-provider is 'openai-compatible'");
      }
      return createOpenAICompatible({
        name: 'byo',
        apiKey: input.apiKey,
        baseURL: input.baseUrl.replace(/\/+$/, ''),
        // Most BYO targets (OpenRouter proxies, AI Gateway, modern vLLM with
        // --guided-json) accept response_format: { type: 'json_schema' }. With
        // this flag off, the SDK would warn and send plain text.
        supportsStructuredOutputs: true,
        includeUsage: true,
      })(input.modelId);
    }
  }
}
