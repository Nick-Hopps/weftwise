/** 已确认的输入错误。来源 ID、文件名和预算里的数字不能触发 Worker 的网络重试。 */
export class SourceInputError extends Error {
  override readonly name = 'SourceInputError';
}
