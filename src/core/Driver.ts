import { CallModel } from './Calls';

export interface Driver {
    callModel(call: CallModel): Promise<any>;
}
