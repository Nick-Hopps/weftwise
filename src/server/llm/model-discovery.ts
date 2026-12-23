import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { MODEL_CLI_IDS, type ModelDiscovery } from '@/lib/contracts';

const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com'] : [''];

// 只探测 PATH 中固定名称的文件，不运行命令或载入客户端配置。
export async function discoverModelClis(): Promise<ModelDiscovery> {
  const directories = [...new Set((process.env.PATH ?? '').split(delimiter).filter(isAbsolute))];
  const found = await Promise.all(
    MODEL_CLI_IDS.map(async (id) => {
      for (const dir of directories) {
        for (const suffix of extensions) {
          const file = join(dir, id + suffix);
          try {
            if (!(await stat(file)).isFile()) continue;
            await access(file, constants.X_OK);
            return true;
          } catch {
            // 失效的符号链接、不可读目录和不可执行的同名文件不影响后续目录。
          }
        }
      }
      return false;
    }),
  );
  return { installed: MODEL_CLI_IDS.filter((_, index) => found[index]) };
}
