import { getTeachingStart } from '../db/repos/profiles-repo';
import { LOCAL_USER_ID } from '../middleware/user';

/** 采集与选区解释只使用显式设置的起点。补讲的全局回退由调用方处理。 */
export function subjectReaderContext(subjectId: string): string | undefined {
  return getTeachingStart(LOCAL_USER_ID, subjectId);
}
