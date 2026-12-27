import type { EmbeddingModelV2, ImageModelV2, LanguageModelV2, LanguageModelV2StreamPart } from '@ai-sdk/provider';
import { wrapLanguageModel } from 'ai';

/** 停派会原样抛出同批首错。该错误的响应正文、用量属于另一项，不能作为本次请求的结果。 */
export function isDispatchFailure(error: unknown, check?: () => void): boolean {
  try {
    check?.();
    return false;
  } catch (reason) {
    return reason === error;
  }
}

type TokenUsage = { inputTokens?: number; outputTokens?: number };
type TokenCounts = Required<TokenUsage>;

/** 每次 API 尝试独立跟踪。供应商返回 finish 时即扣额度，不等工具完成或连接关闭。 */
export function trackStreamUsage(
  model: LanguageModelV2,
  record: (total: TokenCounts) => void,
  charge?: (delta: TokenCounts) => void,
) {
  let inputTokens = 0;
  let outputTokens = 0;
  let stepInput = 0;
  let stepOutput = 0;
  let settled = false;

  function add(input: number, output: number) {
    if (!input && !output) return;
    inputTokens += input;
    outputTokens += output;
    charge?.({ inputTokens: input, outputTokens: output });
  }

  function reportStep(usage: TokenUsage) {
    if (settled) return;
    const input = Math.max(0, (usage.inputTokens ?? 0) - stepInput);
    const output = Math.max(0, (usage.outputTokens ?? 0) - stepOutput);
    stepInput += input;
    stepOutput += output;
    add(input, output);
  }

  return {
    model: wrapLanguageModel({
      model,
      middleware: {
        async wrapStream({ doStream }) {
          const result = await doStream();
          return {
            ...result,
            stream: result.stream.pipeThrough(new TransformStream<LanguageModelV2StreamPart, LanguageModelV2StreamPart>({
              transform(part, controller) {
                if (part.type === 'finish' && part.usage) reportStep(part.usage);
                controller.enqueue(part);
              },
            })),
          };
        },
      },
    }),
    // 工具循环的步骤回调只补差，下一次请求重新计数。结构化生成只有一步。
    finishStep(usage: TokenUsage) {
      reportStep(usage);
      stepInput = stepOutput = 0;
    },
    // 即便流在 finish 之后报错，也保留已经确认的消耗。汇总值与错误上的用量不能重复扣。
    settle(usage?: TokenUsage) {
      if (!settled) {
        settled = true;
        add(Math.max(0, (usage?.inputTokens ?? 0) - inputTokens), Math.max(0, (usage?.outputTokens ?? 0) - outputTokens));
        if (inputTokens || outputTokens) record({ inputTokens, outputTokens });
      }
      return { inputTokens, outputTokens };
    },
  };
}

// SDK 的网络重试发生在 prepareStep 之后。只在真正发出请求前复核，已返回的用量和结果仍正常结算。
export function guardLanguageModel(model: LanguageModelV2, assertCanDispatch?: () => void): LanguageModelV2 {
  if (!assertCanDispatch) return model;
  return wrapLanguageModel({
    model,
    middleware: {
      async wrapStream({ doStream }) {
        assertCanDispatch();
        return doStream();
      },
      async wrapGenerate({ doGenerate }) {
        assertCanDispatch();
        return doGenerate();
      },
    },
  });
}

export function guardEmbeddingModel(model: EmbeddingModelV2<string>, assertCanDispatch?: () => void): EmbeddingModelV2<string> {
  if (!assertCanDispatch) return model;
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    maxEmbeddingsPerCall: model.maxEmbeddingsPerCall,
    supportsParallelCalls: model.supportsParallelCalls,
    doEmbed(options) {
      assertCanDispatch();
      return model.doEmbed(options);
    },
  };
}

export function guardImageModel(model: ImageModelV2, assertCanDispatch?: () => void): ImageModelV2 {
  if (!assertCanDispatch) return model;
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    maxImagesPerCall: model.maxImagesPerCall,
    doGenerate(options) {
      assertCanDispatch();
      return model.doGenerate(options);
    },
  };
}
