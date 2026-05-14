import { CallModel } from './Calls';
import { TokenUsage } from './AgenticTask';

export interface Driver {
    callModel(call: CallModel): Promise<any>;

    initialUsage(): TokenUsage;
    extractUsage(response: any): TokenUsage;
    addUsage(acc: TokenUsage, response: any): TokenUsage;
}
