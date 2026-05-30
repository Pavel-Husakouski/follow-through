export interface Logger {
    log(...args: unknown[]): void;
    error(...args: unknown[]): void;
    waiting(): void;
    hidden(...args: unknown[]): void;
}

const format = (args: unknown[]) => args.map(String).join(' ');

/** Live console output + dot-line state. One shared instance. */
export class ConsoleSink implements Logger {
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

    hidden() {}

    private flushDotLine() {
        if (this.inDotLine) {
            process.stdout.write('\n');
            this.inDotLine = false;
        }
    }
}

/**
 * Captures a per-root line buffer while forwarding live output to a shared sink.
 * Routing each root's tasks through a dedicated BufferedLogger yields a per-root log.txt,
 * while the shared sink keeps live console output (and dot-line state) consistent.
 */
export class BufferedLogger implements Logger {
    private readonly lines = new Array<string>();

    constructor(private readonly sink: Logger) {}

    waiting() {
        this.sink.waiting();
    }

    log(...args: unknown[]) {
        this.sink.log(...args);
        this.lines.push(format(args));
    }

    error(...args: unknown[]) {
        this.sink.error(...args);
        this.lines.push(format(args));
    }

    hidden(...args: unknown[]) {
        this.lines.push(format(args));
    }

    toString() {
        return this.lines.join('\n');
    }
}
