import { setTimeout } from 'timers/promises';
import { SystemCall } from './SystemCall';

export abstract class System {
    private MAX_STEPS = 50;

    private resultMap = new Map<AsyncGenerator<SystemCall, SystemCall, Promise<any>>, Promise<any>>();

    protected abstract onCall(value: SystemCall): Promise<any>;

    async run(taskList: AsyncGenerator<SystemCall, SystemCall, Promise<any>>[]) {
        let steps = 0;

        while (true) {
            const task = taskList.shift();

            if (!task) {
                console.log('Starved, no tasks to run. Waiting for new tasks...');

                await setTimeout(1000);

                continue;
            }

            if (steps++ >= this.MAX_STEPS) {
                console.error(`Reached max steps (${this.MAX_STEPS}), stopping.`);
                break;
            }

            const callResult = getDel(this.resultMap, task);
            const { done, value: parameters } = await task.next(callResult);

            if (done === true) {
                continue;
            }

            const result = this.onCall(parameters);

            this.resultMap.set(task, result);

            taskList.push(task);
        }
    }
}

function getDel<K, R>(map: Map<K, R>, key: K): R {
    if (!map.has(key)) {
        return undefined as R;
    }

    const value = map.get(key);
    map.delete(key);
    return value as R;
}
