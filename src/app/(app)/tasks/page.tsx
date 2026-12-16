import { TaskCenter } from '@/components/tasks/task-center';

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{ task?: string | string[] }>;
}) {
  const { task } = await searchParams;
  const target = typeof task === 'string' && task ? task : undefined;
  return <TaskCenter key={target} target={target} />;
}
