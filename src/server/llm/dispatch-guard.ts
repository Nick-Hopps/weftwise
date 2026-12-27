import type { EmbeddingModelV2, ImageModelV2, LanguageModelV2 } from '@ai-sdk/provider';
import { wrapLanguageModel } from 'ai';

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
