import type { System } from './System';

export abstract class SystemCall {
    abstract execute(system: System): Promise<any>;
}
