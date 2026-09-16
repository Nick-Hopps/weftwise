import { describe, expect, it } from 'vitest';
import { zodSchema } from 'ai';
import {
  canonicalJson,
  hashPendingActionPayload,
  normalizePreviewInput,
  normalizeTagBatchPreviewInput,
  normalizeWorkflowPreviewInput,
  PreviewChangeInputSchema,
  PreviewChangeToolInputSchema,
} from '../pending-action-payload';

/** 从判别联合的 provider JSON Schema 里取出全部 operation 与 payload 字段名。 */
async function unionSurface(): Promise<{ operations: string[]; payloadKeys: string[] }> {
  const json = await zodSchema(PreviewChangeInputSchema).jsonSchema as {
    anyOf: Array<{ properties: {
      operation: { const: string };
      payload: { properties?: Record<string, unknown> };
    } }>;
  };
  const operations = json.anyOf.map((variant) => variant.properties.operation.const);
  const payloadKeys = new Set<string>();
  for (const variant of json.anyOf) {
    for (const key of Object.keys(variant.properties.payload.properties ?? {})) {
      payloadKeys.add(key);
    }
  }
  return { operations, payloadKeys: [...payloadKeys].sort() };
}

describe('pending-action payload', () => {
  it('preview_change 的工具 schema 以 object 为根，且字段集与判别联合不漂移', async () => {
    const toolJson = await zodSchema(PreviewChangeToolInputSchema).jsonSchema as {
      type: string;
      properties: {
        operation: { enum: string[] };
        payload: { type: string; properties: Record<string, unknown> };
      };
    };
    const union = await unionSurface();

    expect(toolJson.type).toBe('object');
    expect(toolJson.properties.payload.type).toBe('object');
    expect(JSON.stringify(toolJson)).not.toContain('anyOf');
    expect(toolJson.properties.operation.enum).toEqual(union.operations);
    expect(Object.keys(toolJson.properties.payload.properties).sort()).toEqual(union.payloadKeys);
  });

  it('工具 schema 的 edits / body 字段描述携带与 wiki.patch / wiki.update 相同的约束', async () => {
    const toolJson = await zodSchema(PreviewChangeToolInputSchema).jsonSchema as {
      properties: { payload: { properties: Record<string, { description?: string }> } };
    };
    const { edits, body } = toolJson.properties.payload.properties;
    expect(edits.description).toContain('oldString');
    expect(edits.description).not.toContain('old_string');
    expect(edits.description).toMatch(/verbatim/i);
    expect(edits.description).toMatch(/exactly once/i);
    expect(edits.description).toMatch(/all[\s\S]*(none|nothing)/i);
    expect(body.description).toMatch(/without[\s\S]*frontmatter/i);
  });

  it('工具 schema 放宽的只是形状，operation 与 payload 的配对仍由 normalize 判定', () => {
    const wrongPair = { operation: 'delete', payload: { slug: 'a', title: 'nope' } };
    expect(() => PreviewChangeToolInputSchema.parse(wrongPair)).not.toThrow();
    expect(() => normalizePreviewInput(wrongPair as never, '2026-07-31T00:00:00.000Z')).toThrow();
    expect(() => PreviewChangeToolInputSchema.parse({
      operation: 'delete', payload: { slug: 'a', unexpected: true },
    })).toThrow();
  });

  it('选区配图 workflow payload 严格规范化图片请求与持久化块锚点', () => {
    const effectiveAt = '2026-07-17T00:00:00.000Z';
    const normalized = normalizeWorkflowPreviewInput({
      operation: 'workflow-image-insert-start',
      payload: {
        slug: ' page-a ',
        anchor: {
          start: 10,
          end: 30,
          markdown: 'Selected paragraph.',
          prefix: '# Title\n\n',
          suffix: '\n\nNext paragraph.',
          quote: ' selected paragraph ',
          section: ' Context ',
        },
        request: {
          prompt: ' explain the mechanism visually ',
          alt: ' mechanism diagram ',
          aspectRatio: '16:9',
          style: ' editorial diagram ',
        },
      },
    } as never, effectiveAt);

    expect(normalized).toEqual({
      operation: 'workflow-image-insert-start',
      payload: {
        slug: 'page-a',
        anchor: {
          start: 10,
          end: 30,
          markdown: 'Selected paragraph.',
          prefix: '# Title\n\n',
          suffix: '\n\nNext paragraph.',
          quote: 'selected paragraph',
          section: 'Context',
        },
        request: {
          prompt: 'explain the mechanism visually',
          alt: 'mechanism diagram',
          aspectRatio: '16:9',
          style: 'editorial diagram',
        },
        effectiveAt,
      },
    });
    expect(() => normalizeWorkflowPreviewInput({
      operation: 'workflow-image-insert-start',
      payload: {
        slug: 'page-a',
        anchor: normalized.payload.anchor,
        request: { prompt: 'x', alt: 'y', slug: 'model-controlled' },
      },
    } as never, effectiveAt)).toThrow();
  });

  it('对象 key 顺序不影响 canonical JSON 与 hash', () => {
    expect(canonicalJson({ b: 2, a: { d: 4, c: 3 } }))
      .toBe('{"a":{"c":3,"d":4},"b":2}');

    const left = hashPendingActionPayload({
      conversationId: 'c1',
      subjectId: 's1',
      operation: 'delete',
      payload: { slug: 'a' },
    });
    const right = hashPendingActionPayload({
      subjectId: 's1',
      conversationId: 'c1',
      payload: { slug: 'a' },
      operation: 'delete',
    });

    expect(left).toBe(right);
  });

  it('规范化输入写入服务端 effectiveAt 并裁剪字符串', () => {
    expect(normalizePreviewInput(
      { operation: 'delete', payload: { slug: '  page-a  ' } },
      '2026-07-11T00:00:00.000Z',
    )).toEqual({
      operation: 'delete',
      payload: {
        slug: 'page-a',
        effectiveAt: '2026-07-11T00:00:00.000Z',
      },
    });
  });

  it('规范化 create/update/patch/reenrich 的字段', () => {
    expect(normalizePreviewInput({
      operation: 'create',
      payload: { title: '  标题  ', body: '正文', tags: [' one ', 'two'] },
    }, '2026-07-11T00:00:00.000Z')).toMatchObject({
      operation: 'create',
      payload: { title: '标题', body: '正文', tags: ['one', 'two'] },
    });

    expect(normalizePreviewInput({
      operation: 'update',
      payload: { slug: ' a ', title: ' 新标题 ', body: '新正文' },
    }, '2026-07-11T00:00:00.000Z')).toMatchObject({
      operation: 'update',
      payload: { slug: 'a', title: '新标题', body: '新正文' },
    });

    expect(normalizePreviewInput({
      operation: 'patch',
      payload: { slug: ' a ', edits: [{ oldString: 'old', newString: 'new' }] },
    }, '2026-07-11T00:00:00.000Z')).toMatchObject({
      operation: 'patch',
      payload: { slug: 'a', edits: [{ oldString: 'old', newString: 'new' }] },
    });

    expect(normalizePreviewInput({
      operation: 'reenrich', payload: { slug: ' a ' },
    }, '2026-07-11T00:00:00.000Z')).toMatchObject({
      operation: 'reenrich', payload: { slug: 'a' },
    });
  });

  it('move 只接受不同的 canonical slug', () => {
    expect(normalizePreviewInput({
      operation: 'move', payload: { slug: 'old-page', newSlug: 'folder/new-page' },
    }, '2026-07-14T00:00:00.000Z')).toEqual({
      operation: 'move',
      payload: {
        slug: 'old-page',
        newSlug: 'folder/new-page',
        effectiveAt: '2026-07-14T00:00:00.000Z',
      },
    });
    expect(() => normalizePreviewInput({
      operation: 'move', payload: { slug: 'old-page', newSlug: 'New Page' },
    }, '2026-07-14T00:00:00.000Z')).toThrow(/canonical/i);
    expect(() => normalizePreviewInput({
      operation: 'move', payload: { slug: 'old-page', newSlug: 'old-page' },
    }, '2026-07-14T00:00:00.000Z')).toThrow(/differ/i);
  });

  it('tag-batch 规范化标签并强制 action 对应的 target 形状', () => {
    expect(normalizeTagBatchPreviewInput(
      { action: 'merge', sourceTag: ' Old Tag ', targetTag: ' Canonical ' },
      '2026-07-16T00:00:00.000Z',
    )).toEqual({
      operation: 'tag-batch',
      payload: {
        action: 'merge', sourceTag: 'Old Tag', targetTag: 'Canonical',
        effectiveAt: '2026-07-16T00:00:00.000Z',
      },
    });
    expect(() => normalizeTagBatchPreviewInput(
      { action: 'rename', sourceTag: 'old' },
      '2026-07-16T00:00:00.000Z',
    )).toThrow(/targetTag/i);
    expect(() => normalizeTagBatchPreviewInput(
      { action: 'delete', sourceTag: 'old', targetTag: 'new' },
      '2026-07-16T00:00:00.000Z',
    )).toThrow(/not allowed/i);
  });

  it('拒绝 undefined 与非有限数字', () => {
    expect(() => canonicalJson({ a: undefined })).toThrow(/unsupported/i);
    expect(() => canonicalJson({ a: Number.NaN })).toThrow(/finite/i);
  });

  it('规范化 metadata-patch 四类字段并写入 effectiveAt', () => {
    expect(normalizePreviewInput({
      operation: 'metadata-patch',
      payload: {
        slug: ' page-a ',
        title: ' 新标题 ',
        summary: ' 新摘要 ',
        tags: [' one ', 'two'],
        aliases: [' Alias A ', 'Alias B'],
      },
    } as never, '2026-07-13T00:00:00.000Z')).toEqual({
      operation: 'metadata-patch',
      payload: {
        slug: 'page-a',
        title: '新标题',
        summary: '新摘要',
        tags: ['one', 'two'],
        aliases: ['Alias A', 'Alias B'],
        effectiveAt: '2026-07-13T00:00:00.000Z',
      },
    });
  });

  it('metadata 列表沿用窄写内核的 identity 去重与数量上限', () => {
    expect(normalizePreviewInput({
      operation: 'metadata-patch',
      payload: {
        slug: 'page-a',
        tags: [' One ', 'one', ''],
        aliases: ['Foo Bar', 'foo-bar'],
      },
    }, '2026-07-13T00:00:00.000Z')).toMatchObject({
      payload: { tags: ['One'], aliases: ['Foo Bar'] },
    });

    expect(() => normalizePreviewInput({
      operation: 'metadata-patch',
      payload: {
        slug: 'page-a',
        tags: Array.from({ length: 33 }, (_, index) => `tag-${index}`),
      },
    }, '2026-07-13T00:00:00.000Z')).toThrow(/32/);
  });

  it('规范化 link-ensure 标识字段，逐字保留 oldString/displayText', () => {
    expect(normalizePreviewInput({
      operation: 'link-ensure',
      payload: {
        sourceSlug: ' source ',
        targetSubjectSlug: ' other-subject ',
        targetSlug: ' target ',
        oldString: '  唯一锚点  ',
        displayText: '  展示文本  ',
        mode: 'retarget',
      },
    } as never, '2026-07-13T00:00:00.000Z')).toEqual({
      operation: 'link-ensure',
      payload: {
        sourceSlug: 'source',
        targetSubjectSlug: 'other-subject',
        targetSlug: 'target',
        oldString: '  唯一锚点  ',
        displayText: '  展示文本  ',
        mode: 'retarget',
        effectiveAt: '2026-07-13T00:00:00.000Z',
      },
    });
  });

  it('新 operation 两层 strict，metadata 空提交与非法 link mode 均拒绝', () => {
    const timestamp = '2026-07-13T00:00:00.000Z';
    expect(() => normalizePreviewInput({
      operation: 'metadata-patch', payload: { slug: 'a', body: '禁止字段' },
    } as never, timestamp)).toThrow();
    expect(() => normalizePreviewInput({
      operation: 'metadata-patch', payload: { slug: 'a' }, extra: true,
    } as never, timestamp)).toThrow();
    expect(() => normalizePreviewInput({
      operation: 'link-ensure',
      payload: { sourceSlug: 'a', targetSlug: 'b', oldString: 'B', mode: 'invalid' },
    } as never, timestamp)).toThrow();
    expect(() => normalizePreviewInput({
      operation: 'link-ensure',
      payload: {
        sourceSlug: 'a', targetSlug: 'b', oldString: 'B', mode: 'link', unknown: true,
      },
    } as never, timestamp)).toThrow();
  });

  it('新 operation 规范化后 canonical hash 稳定且 operation 参与 hash', () => {
    const effectiveAt = '2026-07-13T00:00:00.000Z';
    const normalized = normalizePreviewInput({
      operation: 'metadata-patch', payload: { slug: ' a ', tags: [' x '] },
    } as never, effectiveAt);
    const left = hashPendingActionPayload({
      conversationId: 'c1', subjectId: 's1',
      operation: normalized.operation, payload: normalized.payload,
    });
    const right = hashPendingActionPayload({
      subjectId: 's1', conversationId: 'c1', payload: normalized.payload,
      operation: normalized.operation,
    });
    expect(left).toBe(right);
    expect(left).not.toBe(hashPendingActionPayload({
      conversationId: 'c1', subjectId: 's1',
      operation: 'link-ensure', payload: normalized.payload,
    }));
  });
});
