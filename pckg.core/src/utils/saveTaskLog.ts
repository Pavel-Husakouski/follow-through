import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AgenticTask } from '../core/index.js';

export function saveTaskLog(tasks: AgenticTask[], outputDir: string): void {
    for (const task of tasks) {
        const filename = path.resolve(outputDir, `${task.name}.json`);
        writeFileSync(filename, JSON.stringify(task.journal, null, 2));
    }
}
