export function doNothing() {}

const PENDING = Symbol('pending');

export async function isResolved(stored: Promise<any>) {
    const result = await Promise.race([stored, Promise.resolve(PENDING)]);

    return result !== PENDING;
}
