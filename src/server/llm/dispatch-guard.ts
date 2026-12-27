import type { EmbeddingModelV2, ImageModelV2, LanguageModelV2, LanguageModelV2StreamPart, LanguageModelV2Usage } from '@ai-sdk/provider';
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

/** SDK 等工具完成才通知 onStepFinish。在供应商报告用量时就让其他页看见这笔消耗。 */
export function observeStreamUsage(model: LanguageModelV2, report: (usage: LanguageModelV2Usage) => void) {
  return wrapLanguageModel({
    model,
    middleware: {
      async wrapStream({ doStream }) {
        const result = await doStream();
        return {
          ...result,
          stream: result.stream.pipeThrough(new TransformStream<LanguageModelV2StreamPart, LanguageModelV2StreamPart>({
            transform(part, controller) {
              if (part.type === 'finish' && part.usage) report(part.usage);
              controller.enqueue(part);
            },
          })),
        };
      },
    },
  });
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
