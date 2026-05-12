export interface Logger {
    log(...args: unknown[]): void;
    error(...args: unknown[]): void;
    waiting(): void;
}

export class DotLogger implements Logger {
    private inDotLine = false;

    waiting() {
        process.stdout.write('.');
        this.inDotLine = true;
    }

    log(...args: unknown[]) {
        this.flushDotLine();
        console.log(...args);
    }

    error(...args: unknown[]) {
        this.flushDotLine();
        console.error(...args);
    }

    private flushDotLine() {
        if (this.inDotLine) {
            process.stdout.write('\n');
            this.inDotLine = false;
        }
    }
}

