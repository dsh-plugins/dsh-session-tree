export interface ResourceOwner {
  effect?(fn: () => (() => void) | Promise<unknown> | void): unknown;
}

export class ResourceScope {
  private closed = false;
  private readonly resources = new Set<() => void>();

  get disposed(): boolean {
    return this.closed;
  }

  add(dispose: () => void): () => void {
    if (this.closed) {
      dispose();
      return () => {};
    }
    this.resources.add(dispose);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      this.resources.delete(dispose);
      dispose();
    };
  }

  dispose = (): void => {
    if (this.closed) return;
    this.closed = true;
    const list = [...this.resources].reverse();
    this.resources.clear();
    for (const dispose of list) {
      dispose();
    }
  };
}

export function ownedScope(owner?: ResourceOwner): ResourceScope {
  const scope = new ResourceScope();
  owner?.effect?.(() => scope.dispose);
  return scope;
}
