import { Logger } from '../utils';
import { AgenticTask, TokenUsage } from './AgenticTask';

export interface TaskFactory {
    create(name: string, values: Record<string, string>, logger: Logger): AgenticTask;
    tasksFor(logger: Logger): AgenticTask[];
    usage(tasks?: AgenticTask[]): TokenUsage;
}
