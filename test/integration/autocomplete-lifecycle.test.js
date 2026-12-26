const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { Emitter, Disposable } = require("lumine");
const { AutocompleteWatchEditor } = require("../../lib/autocomplete");

describe("explorer expression autocomplete service lifecycle", () => {
  let consumer, editor, emitter;
  beforeEach(() => {
    consumer = new AutocompleteWatchEditor();
    emitter = new Emitter();
    editor = { onDidDestroy: (callback) => emitter.on("destroy", callback) };
  });
  afterEach(() => {
    consumer.revoke();
    emitter.dispose();
  });

  it("connects editors created before the service arrives", (t) => {
    consumer.watchPanelEditor(editor);
    const service = t.mock.fn(
      (
        (value) => () =>
          value
      )(new Disposable()),
    );
    consumer.consume(service);
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        service.mock.calls,
        [editor, ["default", "workspace-center"]],
      ),
    );
  });

  it("moves existing editors to a replacement and ignores the old detach", (t) => {
    const oldWatch = new Disposable(t.mock.fn());
    const newWatch = new Disposable(t.mock.fn());
    t.mock.method(oldWatch, "dispose");
    t.mock.method(newWatch, "dispose");
    const original = consumer.consume(() => oldWatch);
    consumer.watchPanelEditor(editor);
    consumer.consume(() => newWatch);
    assert.equal(oldWatch.dispose.mock.callCount(), 1);
    original.dispose();
    assert.equal(consumer.editors.get(editor), newWatch);
    assert.equal(newWatch.dispose.mock.callCount(), 0);
    emitter.emit("destroy");
    assert.equal(newWatch.dispose.mock.callCount(), 1);
    assert.ok(consumer.editors.size === 0);
  });

  it("reconnects existing editors to the previous live service through ServiceHub", (t) => {
    const hub = lumine.packages.serviceHub;
    const connection = hub.consume("autocomplete.watch-editor", "^1.0.0", (service) =>
      consumer.consume(service),
    );
    const earlier = t.mock.fn(() => new Disposable());
    const current = t.mock.fn(() => new Disposable());
    const first = hub.provide("autocomplete.watch-editor", "1.0.0", earlier);
    const second = hub.provide("autocomplete.watch-editor", "1.0.0", current);
    const duplicate = hub.provide("autocomplete.watch-editor", "1.0.0", current);
    try {
      consumer.watchPanelEditor(editor);
      const currentWatch = consumer.editors.get(editor);
      duplicate.dispose();
      assert.deepEqual(
        current.mock.calls.map((call) => call.arguments),
        [[editor, ["default", "workspace-center"]]],
      );
      assert.equal(consumer.editors.get(editor), currentWatch);
      assert.equal(currentWatch.disposed, false);

      second.dispose();

      assert.equal(currentWatch.disposed, true);
      assert.deepEqual(
        earlier.mock.calls.map((call) => call.arguments),
        [[editor, ["default", "workspace-center"]]],
      );
      const earlierWatch = consumer.editors.get(editor);
      first.dispose();
      assert.equal(earlierWatch.disposed, true);
      assert.equal(consumer.editors.get(editor), null);
    } finally {
      connection.dispose();
      duplicate.dispose();
      second.dispose();
      first.dispose();
    }
  });
});
