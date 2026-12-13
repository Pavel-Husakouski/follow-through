import type { System } from './System.js';

export abstract class SystemCall {
    abstract execute(system: System): Promise<any>;
}
