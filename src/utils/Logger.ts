export interface Logger {
    log(...args: unknown[]): void;
    error(...args: unknown[]): void;
    waiting(): void;

    hidden(s: string): void;
}

export class DotLogger implements Logger {
    textBuffer = new Array<string>();

    private inDotLine = false;

    waiting() {
        process.stdout.write('.');
        this.inDotLine = true;
    }

    log(...args: unknown[]) {
        this.flushDotLine();
        console.log(...args);
        this.textBuffer.push(args.map(String).join(' '));
    }

    hidden(...args: unknown[]) {
        this.textBuffer.push(args.map(String).join(' '));
    }

    error(...args: unknown[]) {
        this.flushDotLine();
        console.error(...args);
        this.textBuffer.push(args.map(String).join(' '));
    }

    private flushDotLine() {
        if (this.inDotLine) {
            process.stdout.write('\n');
            this.inDotLine = false;
        }
    }

    toString() {
        return this.textBuffer.join('\n');
    }
}

