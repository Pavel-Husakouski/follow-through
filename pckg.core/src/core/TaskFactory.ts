import { Logger } from '../utils/index.js';
import { AgenticTask, TokenUsage } from './AgenticTask.js';

export interface TaskFactory {
    create(name: string, values: Record<string, string>, logger: Logger): AgenticTask;
    tasksFor(logger: Logger): AgenticTask[];
    usage(tasks?: AgenticTask[]): TokenUsage;
}
