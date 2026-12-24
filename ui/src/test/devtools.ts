// Counts which components React rendered, through the hook React DevTools uses, so a test can
// count work without the components carrying instrumentation. A setup file: it has to be in place
// before react-dom loads.

/** Function, forwardRef and memo components, by React's fiber tags. */
const COMPONENTS = new Set([0, 11, 15]);
/** Set on a fiber whose component function ran in this commit. */
const PERFORMED_WORK = 1;

type Fiber = {
  readonly tag: number;
  readonly type: unknown;
  readonly flags: number;
  readonly child: unknown;
  readonly sibling: unknown;
  readonly alternate: unknown;
};

function isFiber(value: unknown): value is Fiber {
  return typeof value === "object" && value !== null && "tag" in value && "alternate" in value;
}

/** The instances of each component that rendered, by the component's name. */
const rendered = new Map<string, Set<object>>();
/** One token for a component instance, which React keeps as two fibers in turn. */
const instances = new WeakMap<object, object>();

function visit(next: Fiber, prev: Fiber | null): void {
  if (COMPONENTS.has(next.tag) && (prev === null || (next.flags & PERFORMED_WORK) !== 0)) {
    const name = typeof next.type === "function" ? next.type.name : "";
    const instance = instances.get(next) ?? (prev === null ? {} : (instances.get(prev) ?? {}));
    instances.set(next, instance);
    if (prev !== null) instances.set(prev, instance);
    rendered.set(name, (rendered.get(name) ?? new Set()).add(instance));
  }
  // The same child as before means React never went below here.
  if (prev !== null && next.child === prev.child) return;
  for (let child = next.child; isFiber(child); child = child.sibling) {
    visit(child, isFiber(child.alternate) ? child.alternate : null);
  }
}

function committed(_renderer: unknown, root: unknown): void {
  if (typeof root !== "object" || root === null || !("current" in root)) return;
  const current = root.current;
  if (isFiber(current)) visit(current, isFiber(current.alternate) ? current.alternate : null);
}

const KEY = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const existing: unknown = Reflect.get(window, KEY);
if (typeof existing === "object" && existing !== null) {
  // Fast refresh put its hook there first; hear the commits and pass them on.
  const before: unknown = Reflect.get(existing, "onCommitFiberRoot");
  Reflect.set(existing, "onCommitFiberRoot", (...args: unknown[]) => {
    committed(args[0], args[1]);
    if (typeof before === "function") Reflect.apply(before, existing, args);
  });
} else {
  Reflect.set(window, KEY, {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: committed,
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    checkDCE: () => {},
  });
}

/** Starts counting afresh; the returned reader says how many instances of a component rendered. */
export function countRenders(): (component: string) => number {
  rendered.clear();
  return (component) => rendered.get(component)?.size ?? 0;
}
