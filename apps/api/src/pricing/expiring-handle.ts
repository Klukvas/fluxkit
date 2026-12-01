/**
 * `value` behind a Proxy that throws `expired()` on any use once `isOpen()` is false: reading a member, calling a method,
 * setting a member. What a method returns (a query builder, the promise of a query) is wrapped the same way, so a query
 * built while the transaction was open cannot run after it ended (on a connection already back in the pool). Methods are
 * called on the real object, never on the proxy, so the wrapped object's own internals are untouched; data members,
 * constructors and read-only non-configurable members are handed out as they are (Proxy invariants, and Drizzle reads
 * them, e.g. the class in `is()`), so only the first read of a member is guarded, not what is done with a member later.
 */
export function expiringHandle<T extends object>(
  value: T,
  isOpen: () => boolean,
  expired: () => Error,
): T {
  const assertOpen = () => {
    if (!isOpen()) throw expired();
  };
  const wrap = (inner: unknown): unknown =>
    typeof inner === "object" && inner !== null ? guard(inner) : inner;

  function guard<O extends object>(target: O): O {
    return new Proxy(target, {
      get(object, property) {
        assertOpen();
        const member: unknown = Reflect.get(object, property, object);
        if (property === "constructor" || isFixed(object, property)) return member;
        if (typeof member !== "function") return member;
        return (...args: unknown[]) => {
          assertOpen();
          return wrap(Reflect.apply(member as (...a: unknown[]) => unknown, object, args));
        };
      },
      set(object, property, next) {
        assertOpen();
        return Reflect.set(object, property, next, object);
      },
    });
  }

  return guard(value);
}

/** A non-configurable, non-writable own data member: a Proxy must answer it unchanged. */
function isFixed(object: object, property: string | symbol): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(object, property);
  return (
    descriptor !== undefined && descriptor.configurable === false && descriptor.writable === false
  );
}
