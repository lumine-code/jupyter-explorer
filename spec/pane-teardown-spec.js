const ExplorerPane = require("../lib/explorer-pane");

// A pane drops an item only when the item tells it so. Losing the kernel
// service destroys the item directly rather than through `pane.destroyItem`,
// which would otherwise leave the tab behind holding an emptied element.

describe("jupyter-explorer pane teardown", () => {
  jasmine.itWithDocumentFocus(
    "does not override an explicit expression focus with a pending pane handoff",
    async () => {
      const item = new ExplorerPane();
      try {
        jasmine.attachToDOM(item.element);
        const redirect = spyOn(item, "focus");
        item.element.focus();
        expect(item.focusFrame.pending).toBeTrue();
        item.focusExpression();
        const active = document.activeElement;
        expect(active).not.toBe(item.element);
        await window.waitForFrames(() => !item.focusFrame.pending);
        expect(document.activeElement).toBe(active);
        expect(redirect).not.toHaveBeenCalled();
      } finally {
        item.destroy();
      }
    },
  );

  it("leaves no tab behind when destroyed directly", () => {
    const item = new ExplorerPane();
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);

    expect(pane.getItems()).toContain(item);

    item.destroy();

    expect(pane.getItems()).not.toContain(item);
  });

  it("survives being destroyed twice", () => {
    const item = new ExplorerPane();
    item.destroy();
    expect(() => item.destroy()).not.toThrow();
  });
});
