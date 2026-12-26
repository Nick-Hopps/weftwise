// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OverlayPortal } from '@/components/ui/overlay-portal';
import { ImportConflictDialog, suggestSubjectSlug } from '../import-conflict-dialog';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/' }));

afterEach(cleanup);

describe('suggestSubjectSlug', () => {
  it('从文件名推导不冲突的 slug', () => {
    expect(suggestSubjectSlug('math.zip', [])).toBe('math');
    expect(suggestSubjectSlug('math.zip', ['math'])).toBe('math-2');
    expect(suggestSubjectSlug('math.zip', ['math', 'math-2'])).toBe('math-3');
    expect(suggestSubjectSlug('中文资料.zip', [])).toBe('');
    expect(suggestSubjectSlug('Math Notes.zip', ['math-notes'])).toBe('math-notes-2');
  });

  it('长文件名加后缀仍不超长', () => {
    const name = 'a'.repeat(70) + '.zip';
    const slug = suggestSubjectSlug(name, []);
    expect(slug).toHaveLength(60);
    const taken = suggestSubjectSlug(name, [slug]);
    expect(taken.length).toBeLessThanOrEqual(60);
    expect(taken.endsWith('-2')).toBe(true);
  });
});

describe('ImportConflictDialog', () => {
  it('预填建议 slug，实时校验重名并携新 slug 确认', () => {
    const confirm = vi.fn();
    const close = vi.fn();
    render(
      <OverlayPortal>
        <ImportConflictDialog
          file={new File(['x'], 'math.zip')}
          existingSlugs={['math', 'math-2']}
          pending={false}
          error={null}
          onConfirm={confirm}
          onClose={close}
        />
      </OverlayPortal>,
    );
    const input = screen.getByLabelText('Slug') as HTMLInputElement;
    expect(input.closest('.form-dialog')).toBe(screen.getByRole('dialog'));
    expect(input.value).toBe('math-3');
    const submit = screen.getByRole('button', { name: /Import with this slug/ }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.change(input, { target: { value: 'math' } });
    expect(screen.getByText(/already used by another subject/)).toBeTruthy();
    expect(submit.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByText(/Enter a slug/)).toBeTruthy();
    expect(submit.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'Fresh-Slug-' } });
    expect((input as HTMLInputElement).value).toBe('fresh-slug-');
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(confirm).toHaveBeenCalledWith('fresh-slug');
  });

  it('完整展示导入错误并支持关闭，待提交时禁用操作', () => {
    const long = 'Import failed: ' + 'the archive contains a very long reason '.repeat(6);
    render(
      <OverlayPortal>
        <ImportConflictDialog
          file={new File(['x'], 'math.zip')}
          existingSlugs={['math']}
          pending={false}
          error={long}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </OverlayPortal>,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(long);
    expect(alert.className).not.toContain('truncate');
    expect(alert.className).toContain('break-words');
    cleanup();
    render(
      <OverlayPortal>
        <ImportConflictDialog
          file={new File(['x'], 'math.zip')}
          existingSlugs={['math']}
          pending
          error={null}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </OverlayPortal>,
    );
    expect((screen.getByRole('button', { name: /Import with this slug/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
