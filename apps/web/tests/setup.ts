// The code under test only needs window for one event; a plain EventTarget is enough.
Object.assign(globalThis, { window: new EventTarget() });
