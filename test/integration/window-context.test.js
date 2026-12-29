const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Explorer presentations across native windows", () => {
  let item;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    require("@lumine-code/etch").setScheduler(lumine.views);
    await lumine.packages.activatePackage("jupyter-explorer");
  });
  afterEach(async () => {
    if (item) {
      const pane = lumine.workspace.paneForItem(item);
      if (pane) await pane.destroyItem(item, true);
      else await item.destroy();
    }
    await lumine.workspace.discardEditorWindows();
  });
  it("does not consume the explore shortcut outside an editor", async () => {
    const command = "jupyter-explorer:explore";
    const editor = await lumine.workspace.open();
    assert.deepEqual(
      lumine.keymaps.findKeyBindings({ target: lumine.workspace.getElement(), command }),
      [],
    );
    assert.equal(lumine.keymaps.findKeyBindings({ target: editor.element, command }).length, 1);
    assert.equal(lumine.commands.canDispatch(editor.element, command), false);
    editor.destroy();
  });
  it("retains a real Plotly chart, its zoom and native pointer context through detach and attach", async (t) => {
    const { ResponsivePlot } = require("../../lib/explorer");
    const plot = new ResponsivePlot({
      figure: { data: [{ x: [1, 2], y: [3, 4], type: "scatter" }], layout: {} },
      is3D: false,
    });
    plot.element.style.cssText = "width:500px;height:350px";
    item = {
      getTitle: () => "Plot",
      canCopy: () => false,
      element: plot.element,
      destroy: () => plot.destroy(),
    };
    const workspace = lumine.workspace;
    await workspace.open(item);
    plot.refs.container.style.cssText = "width:500px;height:350px";
    await plot.tryDraw();
    assert.equal(plot.error, null);
    await globalThis.conditionPromise(() => plot._drawn);
    const gd = plot.refs.container;
    await plot.Plotly.relayout(gd, { "xaxis.range": [1.1, 1.6] });
    const extra = await workspace.detachItem(item);
    assert.equal(plot.refs.container, gd);
    assert.equal(plot.document, extra.getDocument());
    assert.deepEqual(gd.layout.xaxis.range, [1.1, 1.6]);
    assert.notEqual(gd.querySelector("svg.main-svg"), null);
    const move = t.mock.method(plot, "handleMouseMove");
    plot.handleMouseDown({
      button: 2,
      clientX: 20,
      clientY: 20,
      preventDefault() {},
      stopPropagation() {},
    });
    window.dispatchEvent(new MouseEvent("mousemove"));
    assert.equal(move.mock.callCount(), 0);
    const remoteWindow = extra.getDocument().defaultView;
    remoteWindow.dispatchEvent(new remoteWindow.MouseEvent("mouseup", { button: 0, buttons: 2 }));
    assert.ok(plot._pan);
    remoteWindow.dispatchEvent(
      new remoteWindow.MouseEvent("mouseup", { button: 2, clientX: 20, clientY: 20 }),
    );
    assert.equal(plot._pan, null);
    await workspace.attachWindow(extra);
    assert.equal(plot.refs.container, gd);
    assert.equal(plot.document, workspace.getMainWindow().getDocument());
    assert.deepEqual(gd.layout.xaxis.range, [1.1, 1.6]);
  });
});
