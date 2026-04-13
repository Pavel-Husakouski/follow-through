import { SystemCall } from './SystemCall';

export interface StepByStep {
    step(): AsyncGenerator<SystemCall>;
}
