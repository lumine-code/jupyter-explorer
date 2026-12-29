const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const etch = require("@lumine-code/etch");
const Explorer = require("../../lib/explorer");
const { ResponsivePlot } = Explorer;
const { ExplorerStore } = require("../../lib/explorer-store");

const theme = { text: "rgb(255, 255, 255)", grid: "rgb(80, 80, 80)" };
const figure = (value = 1) => ({ data: [{ x: [value], y: [2] }], layout: {} });

describe("explorer plot lifetime", () => {
  let plot;
  let runtime;

  beforeEach((t) => {
    t.mock.method(ResponsivePlot.prototype, "didMount", () => {});
    runtime = {
      Icons: { camera: {} },
      newPlot: t.mock.fn(globalThis.mockResult.value(Promise.resolve())),
      react: t.mock.fn(globalThis.mockResult.value(Promise.resolve())),
      purge: t.mock.fn(),
    };
    plot = new ResponsivePlot({ figure: figure() });
    plot.Plotly = runtime;
    plot.refs.container.on = t.mock.fn();
  });

  afterEach(() => plot?.destroy());

  function pan() {
    plot.refs.container._fullLayout = {
      xaxis: { range: [0, 10], _length: 100 },
      yaxis: { range: [10, 30], _length: 200 },
    };
    plot.handleMouseDown(new MouseEvent("mousedown", { button: 2, clientX: 10, clientY: 10 }));
  }

  function move(x, y) {
    window.dispatchEvent(new MouseEvent("mousemove", { buttons: 2, clientX: x, clientY: y }));
  }

  function release(x, y) {
    window.dispatchEvent(new MouseEvent("mouseup", { button: 2, clientX: x, clientY: y }));
  }

  it("settles a right drag using a release over a control that stops bubbling", async (t) => {
    runtime.relayout = t.mock.fn();
    const target = document.createElement("button");
    globalThis.attachToDOM(target);
    target.addEventListener("mouseup", (event) => event.stopPropagation(), { once: true });
    pan();
    move(30, 25);
    target.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, button: 2, clientX: 20, clientY: 30 }),
    );
    await globalThis.flushMicrotasks();
    assert.equal(runtime.relayout.mock.callCount(), 1);
    assert.deepEqual(runtime.relayout.mock.calls[0].arguments[1], {
      "xaxis.range": [-1, 9],
      "yaxis.range": [12, 32],
    });
    assert.equal(plot._pan, null);
    assert.equal(plot.panFrame.pending, false);
  });

  it("coalesces right drags and publishes the release after a pending relayout", async (t) => {
    const slow = Promise.withResolvers();
    runtime.relayout = t.mock.fn(() => slow.promise);
    pan();
    for (let i = 1; i <= 100; i++) move(10 + i, 10 + i);
    assert.equal(runtime.relayout.mock.callCount(), 0);
    await globalThis.waitForFrames(() => runtime.relayout.mock.callCount() > 0);
    assert.equal(runtime.relayout.mock.callCount(), 1);
    assert.deepEqual(runtime.relayout.mock.calls[0].arguments[1], {
      "xaxis.range": [-10, 0],
      "yaxis.range": [20, 40],
    });
    for (let i = 99; i >= 0; i--) move(10 + i, 10 + i);
    release(30, 50);
    await new Promise(requestAnimationFrame);
    assert.equal(runtime.relayout.mock.callCount(), 1);
    slow.resolve();
    await globalThis.flushMicrotasks();
    assert.equal(runtime.relayout.mock.callCount(), 2);
    assert.deepEqual(runtime.relayout.mock.calls[1].arguments[1], {
      "xaxis.range": [-2, 8],
      "yaxis.range": [14, 34],
    });
    assert.equal(plot._pan, null);
    assert.equal(plot.panFrame.pending, false);
  });

  it("uses the final right-button coordinates even before the next animation frame", async (t) => {
    runtime.relayout = t.mock.fn();
    pan();
    move(30, 25);
    release(20, 30);
    await globalThis.flushMicrotasks();
    assert.equal(runtime.relayout.mock.callCount(), 1);
    assert.deepEqual(runtime.relayout.mock.calls[0].arguments[1], {
      "xaxis.range": [-1, 9],
      "yaxis.range": [12, 32],
    });
    assert.equal(plot.panFrame.pending, false);
  });

  it("retires queued panning on blur, pointer cancellation or a lost button", async (t) => {
    runtime.relayout = t.mock.fn();
    for (const event of [
      new FocusEvent("blur"),
      new PointerEvent("pointercancel"),
      new MouseEvent("mousemove", { buttons: 0 }),
    ]) {
      pan();
      move(30, 35);
      window.dispatchEvent(event);
      release(100, 100);
      assert.equal(plot._pan, null);
      assert.equal(plot.panFrame.pending, false);
    }
    await new Promise(requestAnimationFrame);
    assert.equal(runtime.relayout.mock.callCount(), 0);
  });

  it("keeps a late error from an old pan out of a replacement figure", async (t) => {
    const slow = Promise.withResolvers();
    runtime.relayout = t.mock.fn(() => slow.promise);
    pan();
    move(30, 35);
    await globalThis.waitForFrames(() => runtime.relayout.mock.callCount() > 0);
    move(60, 70);
    const replacement = plot.update({ figure: figure(3) });
    slow.reject(new Error("Retired plot"));
    await replacement;
    await globalThis.flushMicrotasks();
    assert.equal(plot.error, null);
    assert.equal(runtime.relayout.mock.callCount(), 1);
    assert.equal(plot._pan, null);
  });

  it("contains a rejected render and keeps its root and anchor stable", async () => {
    const root = plot.element;
    const anchor = plot.refs.container;
    runtime.newPlot.mock.mockImplementation(
      globalThis.mockResult.value(Promise.reject(new Error("cannot create canvas"))),
    );
    await plot.draw("newPlot", theme);
    etch.updateSync(plot);

    assert.equal(plot.error.message, "cannot create canvas");
    assert.equal(plot.element, root);
    assert.equal(plot.refs.container, anchor);
    assert.ok(plot.element.textContent.includes("Could not render this plot"));
  });

  it("serializes initialization and skips superseded draws that have not started", async () => {
    let finishFirst;
    runtime.newPlot.mock.mockImplementation(
      globalThis.mockResult.value(new Promise((resolve) => (finishFirst = resolve))),
    );
    const first = plot.draw("newPlot", theme);
    await Promise.resolve();
    plot.props = { figure: figure(3) };
    const intermediate = plot.draw("react", theme);
    plot.props = { figure: figure(4) };
    const latest = plot.draw("react", theme);
    assert.equal(runtime.react.mock.callCount(), 0);
    finishFirst();
    await Promise.all([first, intermediate, latest]);

    assert.equal(runtime.react.mock.callCount(), 1);
    assert.deepEqual(runtime.react.mock.calls.at(-1).arguments[1][0].x, [4]);
    assert.equal(plot.refs.container.on.mock.callCount(), 1);
  });

  it("purges a slow plot after its view has already closed", async () => {
    let finish;
    const container = plot.refs.container;
    runtime.newPlot.mock.mockImplementation(
      globalThis.mockResult.value(new Promise((resolve) => (finish = resolve))),
    );
    const pending = plot.draw("newPlot", theme);
    await Promise.resolve();
    plot.destroy();
    finish();
    await pending;

    assert.equal(runtime.purge.mock.callCount(), 2);
    assert.equal(container.on.mock.callCount(), 0);
  });

  it("does not run a queued plot action after the view closes", async (t) => {
    const action = t.mock.fn();
    const pending = plot.plotAction(action);
    plot.destroy();
    await pending;

    assert.equal(action.mock.callCount(), 0);
  });
});

describe("explorer figure reuse", () => {
  it("survives an already-queued patch after the view has closed", () => {
    const store = new ExplorerStore();
    store.setPayload({ kind: "list", columns: ["value"], rows: [[1]] });
    const component = new Explorer({ store });
    store.setExpression("pending patch");
    component.destroy();

    assert.doesNotThrow(() => etch.updateSync(component));
    assert.equal(store.activeGrid, null);
  });
  it("keeps missing and blank numeric cells as plot gaps rather than zeroes", () => {
    const store = new ExplorerStore();
    store.setPayload({
      kind: "dataframe",
      columns: ["value"],
      numeric_columns: ["value"],
      index: [0, 1, 2, 3],
      rows: [[null], [""], [" "], [2]],
    });
    store.setViewMode("line");
    const component = new Explorer({ store });
    try {
      assert.deepEqual(component.plot.props.figure.data[0].y, [null, null, null, 2]);
    } finally {
      component.destroy();
    }
  });

  it("keeps the figure when search highlights, selection, and expression text change", () => {
    const store = new ExplorerStore();
    store.setPayload({
      kind: "dataframe",
      columns: ["value"],
      numeric_columns: ["value"],
      index: [0, 1],
      rows: [[1], [2]],
    });
    store.setViewMode("line");
    const component = new Explorer({ store });
    try {
      const first = component.plot.props.figure;
      store.setSearchMatches([{ row: 0, column: 0 }], 0);
      etch.updateSync(component);
      assert.equal(component.plot.props.figure, first);
      store.setSelectedRow(1);
      etch.updateSync(component);
      assert.equal(component.plot.props.figure, first);
      store.setExpression("another_expression");
      etch.updateSync(component);
      assert.equal(component.plot.props.figure, first);

      store.setXColumn("value");
      etch.updateSync(component);
      assert.notEqual(component.plot.props.figure, first);
    } finally {
      component.destroy();
    }
  });
});
