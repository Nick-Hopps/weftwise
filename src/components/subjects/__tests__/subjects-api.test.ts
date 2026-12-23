import { describe, expect, it, vi } from 'vitest';
import { downloadSubjectExport, subjectExportUrl } from '@/components/subjects/subjects-api';

describe('主题导出地址', () => {
  it('按主题 id 生成导出地址', () => {
    expect(subjectExportUrl('id-a')).toBe('/api/subjects/id-a/export');
  });

  it('通过导航触发导出下载', () => {
    const navigate = vi.fn();
    downloadSubjectExport('id-a', navigate);
    expect(navigate).toHaveBeenCalledWith('/api/subjects/id-a/export');
  });
});
