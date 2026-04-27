import { SystemCall } from './SystemCall';
import { Task } from './Task';
import { isResolved } from '../utils';

export interface RunOptions {}

export abstract class System {
    private readonly MAX_STEPS = 100;

    private readonly resultMap = new Map<Task, Promise<any>>();

    private idCounter = 0;
    private readonly taskList: Task<any>[] = [];

    protected abstract onCall(value: SystemCall): Promise<any>;

    /** Hook called at the end of every scheduler loop iteration. Override to add a delay or other side-effects. */
    protected async onLoopEnd(): Promise<void> {}

    newTask(task: Task) {
        this.taskList.unshift(task.start(this.idCounter++));
    }

    async run(initialTaskList: Task[], options: RunOptions = {}) {
        let steps = 0;

        for (const task of initialTaskList) {
            this.newTask(task);
        }

        while (true) {
            if (this.taskList.length === 0 && this.resultMap.size === 0) {
                console.log('No tasks to run, exiting.');
                break;
            }

            const task = await this.nextTask(this.taskList);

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
                this.taskList.push(task);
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

            // Safety net: yield control briefly to avoid a tight busy-loop
            // while all pending tasks are still awaiting async results.
            await this.onLoopEnd();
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
