/**
 * 只使用合成输入，会消耗指定 CLI 的额度。一次 text / object 各调一次，tool 最多两次。
 * node --import tsx scripts/smoke-cli-provider.ts codex-cli|claude-code|antigravity-cli|github-copilot-cli text|object|tool
 */
import assert from 'node:assert/strict';
import { stepCountIs, streamObject, streamText, tool } from 'ai';
import { z } from 'zod';
import { isCliProvider, CLI_PROVIDER_KINDS } from '../src/server/llm/config-schema';
import { createCliModel } from '../src/server/llm/cli-model';
import { collectStreamObject, collectStreamText } from '../src/server/llm/stream-aggregate';

async function main() {
  const [, , provider, task] = process.argv;
  assert(isCliProvider(provider), '请选择 ' + CLI_PROVIDER_KINDS.join(' / '));
  const opts = { model: createCliModel(provider, 'default', 90_000), maxRetries: 0 };
  if (task === 'object') {
    const result = await collectStreamObject(streamObject({
      ...opts, schema: z.object({ sum: z.literal(5) }), prompt: '计算 2+3，将结果填入 sum。',
    }));
    assert.equal(result.object.sum, 5);
    console.log(provider, task, 'OK', result.usage);
  } else if (task === 'text') {
    const result = await collectStreamText(streamText({ ...opts, prompt: '只输出两个汉字：春天' }));
    assert.equal(result.text.trim(), '春天');
    console.log(provider, task, 'OK', result.usage);
  } else if (task === 'tool') {
    let calls = 0;
    const stream = streamText({
      ...opts, prompt: '调用 lookup 一次查询编号 3 的代号。如果已有结果，直接输出代号，不加解释。',
      tools: {
        lookup: tool({
          description: '通过编号查找代号', inputSchema: z.object({ id: z.literal(3) }),
          execute: async () => { calls++; return { code: 'PEAR-742' }; },
        }),
      },
      prepareStep: ({ stepNumber }) => stepNumber === 0 ? { toolChoice: 'required' } : {},
      stopWhen: stepCountIs(2),
    });
    const result = await collectStreamText(stream);
    assert.equal(calls, 1);
    assert.equal((await stream.steps).length, 2);
    assert.match(result.text, /PEAR-742/);
    console.log(provider, task, 'OK', result.totalUsage);
  } else {
    throw new Error('请选择 text、object 或 tool');
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : '验收失败');
  process.exitCode = 1;
});
