// Objects a template reads by any key (`collections['x']`, `content.branches`)
// without the engine knowing the keys in advance. A Proxy answers every
// non-reserved string key with the loader's promise, which liquidjs awaits.
// Reserved names stay on the target, so liquidjs' own probes (`then`,
// `toLiquid`, `slice`, ...) never trigger a load.

const RESERVED: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(Array.prototype),
  ...Object.getOwnPropertyNames(Object.prototype),
  'toLiquid', 'to_liquid', 'then', 'toJSON', 'size', 'first', 'last', 'next', 'throw', 'return', 'liquidMethodMissing',
]);

function isHandle(key: string | symbol): key is string {
  return typeof key === 'string' && key !== '' && key.length <= 128 && !RESERVED.has(key) && !/^\d+$/u.test(key);
}

function handlerFor<T extends object>(resolve: (key: string) => unknown): ProxyHandler<T> {
  return {
    get(target, key, receiver) {
      return isHandle(key) ? resolve(key) : Reflect.get(target, key, receiver);
    },
    getOwnPropertyDescriptor(target, key) {
      if (!isHandle(key)) return Reflect.getOwnPropertyDescriptor(target, key);
      return { value: resolve(key), writable: false, enumerable: true, configurable: true };
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
  };
}

/** An object whose every key is looked up by `resolve` (which must remember its answers). */
export function keyedObject(resolve: (key: string) => unknown): object {
  return new Proxy({}, handlerFor<object>(resolve));
}

/** A list that also answers by key: `for c in collections` and `collections['x']` both work. */
export function keyedArray(items: unknown[], resolve: (key: string) => unknown): unknown[] {
  return new Proxy(items, handlerFor<unknown[]>(resolve));
}
