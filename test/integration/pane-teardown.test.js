const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const ExplorerPane = require("../../lib/explorer-pane");

// A pane drops an item only when the item tells it so. Losing the kernel
// service destroys the item directly rather than through `pane.destroyItem`,
// which would otherwise leave the tab behind holding an emptied element.

describe("jupyter-explorer pane teardown", () => {
  globalThis.itWithDocumentFocus(
    "does not override an explicit expression focus with a pending pane handoff",
    async (t) => {
      const item = new ExplorerPane();
      try {
        globalThis.attachToDOM(item.element);
        const redirect = t.mock.method(item, "focus", () => {});
        item.element.focus();
        assert.equal(item.focusFrame.pending, true);
        item.focusExpression();
        const active = document.activeElement;
        assert.notEqual(active, item.element);
        await window.waitForFrames(() => !item.focusFrame.pending);
        assert.equal(document.activeElement, active);
        assert.equal(redirect.mock.callCount(), 0);
      } finally {
        item.destroy();
      }
    },
  );

  it("leaves no tab behind when destroyed directly", () => {
    const item = new ExplorerPane();
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);

    assert.ok(pane.getItems().includes(item));

    item.destroy();

    assert.ok(!pane.getItems().includes(item));
  });

  it("survives being destroyed twice", () => {
    const item = new ExplorerPane();
    item.destroy();
    assert.doesNotThrow(() => item.destroy());
  });
});
