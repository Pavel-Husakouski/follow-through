import { setTimeout } from 'timers/promises';
import { SystemCall } from './SystemCall';
import { Task } from './Task';
import { isResolved } from '../utils';

export abstract class System {
    private MAX_STEPS = 100;

    private resultMap = new Map<Task, Promise<any>>();

    protected abstract onCall(value: SystemCall): Promise<any>;

    async run(initialTaskList: Task[]) {
        let steps = 0;
        let idCounter = 0;

        const taskList = initialTaskList.map((t) => t.start(idCounter++));

        while (true) {
            if (taskList.length === 0 && this.resultMap.size === 0) {
                console.log('No tasks to run, exiting.');
                break;
            }

            const task = await this.nextTask(taskList);

            if (task != null) {
                const stored = this.resultMap.get(task);
                let result: any = undefined;

                if (stored !== undefined) {
                    console.assert((await isResolved(stored)) === true, 'Task result should be resolved at this point');

                    result = await stored;

                    this.resultMap.delete(task);
                }

                const { done, value: call } = task.next(result);

                if (done === true) continue;

                this.resultMap.set(task, this.onCall(call));
                taskList.push(task);
            }

            if (task == null) {
                console.log('\nStarved, no tasks to run. Waiting for new tasks...');
            } else {
                steps++;
            }

            if (steps >= this.MAX_STEPS) {
                console.error(`Reached max steps (${this.MAX_STEPS}), stopping.`);
                break;
            }

            await setTimeout(1000);
        }
    }

    private async nextTask(taskList: Task<any>[]) {
        for (let i = 0; i < taskList.length; i++) {
            const task = taskList[i];

            if (task.state !== 'waiting') {
                continue;
            }

            const stored = this.resultMap.get(task);

            if (stored === undefined) {
                taskList.splice(i, 1);
                return task;
            }

            const resolved = await isResolved(stored);

            if (resolved) {
                taskList.splice(i, 1);
                return task;
            }
        }

        return null;
    }
}
