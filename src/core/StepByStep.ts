import { SystemCall } from './SystemCall';

export interface StepByStep {
    step(): Generator<SystemCall, SystemCall>;
}
